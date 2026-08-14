// sdk/platform/vendors/term/term-colors.ts — dynamic-color (OSC 10/11/12, 4/104,
// 110-112) state machine shared by the two renderer wrappers (§6.1 of
// docs/terminal.md). Pure + dependency-light so it loads headless under
// `bun test`: color-spec parsing/formatting, the xterm 256-color palette
// math, and a stateful handler that tracks program overrides on top of an
// OS-theme base so a light/dark token flip can re-apply cleanly.
//
// Why the wrappers need this: ghostty-vt.wasm drops these OSCs outright
// ("OSC 10 requires an allocator, but none was provided" is baked into the
// binary), and while xterm.js applies the SET forms natively, routing both
// renderers through one handler keeps behavior identical — including the
// query (`?`) responses and the override-vs-OS-theme bookkeeping.

// Theme keys for OSC 10 / 11 / 12 in order (FinalTerm dynamic-color codes:
// 10 = default foreground, 11 = default background, 12 = cursor). A single
// OSC 10 with extra `;spec` parts advances through the following codes, per
// xterm's dynamic-colors spec.
const DYNAMIC_KEYS: Record<number, string> = { 10: "foreground", 11: "background", 12: "cursor" };

// The 16 ANSI theme slots, in palette-index order.
export const ANSI_KEYS = [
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
];

const hex2 = (n: number) => n.toString(16).padStart(2, "0");

/**
 * Parse an XParseColor-style color spec into "#rrggbb", or null if it isn't
 * a form we support. Accepts `#rgb`, `#rrggbb`, `#rrrrggggbbbb` (4 digits per
 * component, high byte kept) and `rgb:R/G/B` with 1–4 hex digits per
 * component (each scaled to 8 bits the way xterm does).
 * @param {string} spec
 * @returns {string | null}
 */
export function parseColorSpec(spec: string): string | null {
  spec = (spec || "").trim();
  if (spec.startsWith("#")) {
    const h = spec.slice(1);
    if (!/^[0-9a-fA-F]+$/.test(h)) return null;
    const per = h.length / 3;
    if (![1, 2, 3, 4].includes(per) || !Number.isInteger(per)) return null;
    const comp = (i: number) => {
      const c = h.slice(i * per, (i + 1) * per);
      // #rgb scales 0xf -> 0xff; longer forms keep the high-order byte.
      return per === 1 ? parseInt(c + c, 16) : parseInt(c.slice(0, 2), 16);
    };
    return `#${hex2(comp(0))}${hex2(comp(1))}${hex2(comp(2))}`;
  }
  const m = /^rgb:([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})$/.exec(spec);
  if (m) {
    // Scale an n-digit component to 8 bits (xterm scales by value, not by
    // truncation: 0xf/0xf = 1.0 -> 0xff, 0xfff -> 0xff, 0x800/0xfff -> 0x80).
    const comp = (c: string) => Math.round((parseInt(c, 16) / (16 ** c.length - 1)) * 255);
    return `#${hex2(comp(m[1]))}${hex2(comp(m[2]))}${hex2(comp(m[3]))}`;
  }
  return null;
}

/**
 * Format "#rrggbb" as the 16-bit-per-component `rgb:rrrr/gggg/bbbb` form
 * query responses use (each byte doubled, the xterm convention).
 * @param {string} hex
 */
export function toRgbSpec(hex: string) {
  const h = hex.slice(1);
  const c = (i: number) => h.slice(i * 2, i * 2 + 2);
  return `rgb:${c(0)}${c(0)}/${c(1)}${c(1)}/${c(2)}${c(2)}`;
}

/**
 * Resolve palette index 0-255 against a theme: 0-15 from the ANSI theme
 * slots, 16-231 the 6×6×6 color cube, 232-255 the grayscale ramp.
 * @param {Record<string, string>} theme @param {number} i
 * @returns {string | null}
 */
export function paletteColor(theme: Record<string, string>, i: number): string | null {
  if (i >= 0 && i < 16) return theme[ANSI_KEYS[i]] ?? null;
  if (i >= 16 && i < 232) {
    const n = i - 16;
    const lvl = (v: number) => (v === 0 ? 0 : 55 + v * 40);
    const r = lvl(Math.floor(n / 36));
    const g = lvl(Math.floor((n % 36) / 6));
    const b = lvl(n % 6);
    return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
  }
  if (i >= 232 && i < 256) {
    const v = 8 + (i - 232) * 10;
    return `#${hex2(v)}${hex2(v)}${hex2(v)}`;
  }
  return null;
}

/**
 * Stateful dynamic-color handler — one per terminal. Tracks the program's
 * overrides on top of an OS-theme base so the two stay separable: a query
 * answers with override-else-base, a reset (104/110/111/112) drops just the
 * override, and a desktop light/dark flip swaps the base under intact
 * overrides via reapply().
 *
 * @param {{
 *   getBase: () => Record<string, string>,   // OS-derived theme (hex fields)
 *   apply: (theme: Record<string, string>) => void, // merged theme -> renderer
 *   respond: (s: string) => void,            // response bytes -> program stdin
 * }} opts
 */
export function createDynamicColors({
  getBase,
  apply,
  respond,
}: {
  getBase: () => Record<string, string>; // OS-derived theme (hex fields)
  apply: (theme: Record<string, string>) => void; // merged theme -> renderer
  respond: (s: string) => void; // response bytes -> program stdin
}) {
  /** @type {Record<string, string>} */
  const overrides: Record<string, string> = {}; // theme-key -> hex (10/11/12 + ANSI slots from OSC 4)

  const merged = () => ({ ...getBase(), ...overrides });
  const current = (key: string | number) => overrides[key] ?? getBase()[key];
  const reapply = () => apply(merged());

  // OSC 10/11/12: one or more `;spec` parts; each extra part advances to the
  // next dynamic-color code (xterm's multi-color form).
  function handleDynamic(code: string, payload: string, term: string) {
    let n = Number(code);
    for (const part of payload.split(";")) {
      const key = DYNAMIC_KEYS[n++];
      if (!key) break;
      if (part === "?") {
        respond(`\x1b]${n - 1};${toRgbSpec(current(key) ?? "#000000")}${term}`);
      } else {
        const hex = parseColorSpec(part);
        if (hex) overrides[key] = hex;
      }
    }
    reapply();
  }

  // OSC 4: `idx;spec` pairs. Only 0-15 land in the theme (the renderers'
  // theme objects carry just the ANSI 16); cube/gray indices still answer
  // queries from the computed palette.
  function handlePalette(payload: string, term: string) {
    const parts = payload.split(";");
    for (let k = 0; k + 1 < parts.length; k += 2) {
      const i = Number(parts[k]);
      if (!Number.isInteger(i) || i < 0 || i > 255) continue;
      if (parts[k + 1] === "?") {
        const hex = paletteColor(merged(), i);
        if (hex) respond(`\x1b]4;${i};${toRgbSpec(hex)}${term}`);
      } else {
        const hex = parseColorSpec(parts[k + 1]);
        if (hex && i < 16) overrides[ANSI_KEYS[i]] = hex;
      }
    }
    reapply();
  }

  // OSC 104: reset palette entries (no payload = all of them).
  function handlePaletteReset(payload: string) {
    if (!payload) for (const k of ANSI_KEYS) delete overrides[k];
    else
      for (const part of payload.split(";")) {
        const i = Number(part);
        if (Number.isInteger(i) && i >= 0 && i < 16) delete overrides[ANSI_KEYS[i]];
      }
    reapply();
  }

  return {
    /**
     * Feed one OSC. Returns true when it was a dynamic-color OSC (consumed).
     * @param {string} code @param {string} payload
     * @param {string} [terminator] BEL or ST — echoed on query responses.
     */
    handle(code: string, payload: string, terminator: string = "\x1b\\") {
      if (code === "10" || code === "11" || code === "12") {
        handleDynamic(code, payload, terminator);
        return true;
      }
      if (code === "4") {
        handlePalette(payload, terminator);
        return true;
      }
      if (code === "104") {
        handlePaletteReset(payload);
        return true;
      }
      if (code === "110" || code === "111" || code === "112") {
        delete overrides[DYNAMIC_KEYS[Number(code) - 100]];
        reapply();
        return true;
      }
      return false;
    },
    /** Re-merge after the OS base theme changed (light/dark flip). */
    reapply,
    /** Whether the program has any colors overridden right now. */
    hasOverrides: () => Object.keys(overrides).length > 0,
  };
}
