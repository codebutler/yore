#!/usr/bin/env bun
// Draws the pictures of the start-up theme (yore/) from the Log On window
// itself, so that the two cannot differ: its frame, its banner, a field, and a
// strip of Yore's letters, for a start has no fonts. Run it again when any of
// that changes. It needs a dev server, agent-browser and ImageMagick.
//
//   python3 dev-server.py 8741 &
//   bun scripts/native/linux/start-up/draw.ts [--page http://localhost:8741] [--dark]
//
// The dark ones (yore-dark/) are for whoever has a dark desktop.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { BOOT_LOOK } from "../../../../sdk/platform/renderer/boot-look.js";
import { THEME_PALETTES } from "../../../../sdk/platform/theme-palette.ts";
import { LOG_ON_HEIGHT } from "../../../../shell/platforms/log-on-screen.ts";

const { values } = parseArgs({
  options: {
    page: { type: "string", default: "http://localhost:8741" },
    out: { type: "string" },
    dark: { type: "boolean", default: false },
  },
});
const { dark } = values;
const out = values.out ?? join(import.meta.dir, dark ? "yore-dark" : "yore");
/** The scales a login screen has by itself (`default_scale`, layout.rs). */
const SCALES = [1, 1.5, 2];
const VIEW = { width: 1280, height: 720 };
const TITLES = { start: "Starting Yore", shutdown: "Shutting Down", restart: "Restarting" };
/** Of the window's text: the letters of size 16. */
const LETTER = { width: 7, height: 21, advance: 6.8333, line: 20.8, gap: 10, inset: 20.6 };
const ROW = 24;

function run(command: string, args: readonly string[]): string {
  const done = spawnSync(command, args, { encoding: "utf8", timeout: 120_000 });
  if (done.status !== 0) throw new Error(`${command} ${args.join(" ")}: ${done.stderr}`);
  return done.stdout.trim();
}
const browser = (...args: string[]) =>
  run("bunx", ["agent-browser", "--session", "yore-start-up", ...args]);
/** The last is the file; it holds no date, so that drawing again changes
 *  nothing where nothing changed. */
const magick = (...args: string[]) =>
  run("magick", args.toSpliced(-1, 0, "-strip", "-define", "png:exclude-chunks=date,time"));

/** In the page: puts the window up with other rows, and says where things are. */
const HELPER = `(async () => {
  const load = (path) => import(location.origin + path);
  const [ui, log, tk, z] = await Promise.all([
    load("/sdk/system/environment/internal/ui-environment.ts"),
    load("/shell/platforms/log-on-screen.ts"),
    load("/sdk/gui/toolkit.ts"),
    load("/sdk/platform/z-bands.ts"),
  ]);
  const environment = ui.desktopEnvironment();
  // The banner has no time: the computer may not know it yet.
  Date.prototype.toLocaleTimeString = Date.prototype.toLocaleDateString = () => "";
  let screen = null;
  window.put = async (title, lines) => {
    screen?.close();
    const field = log.logOnField(new tk.Input({ bare: true }).flat()).type("password");
    const banner = new tk.Box();
    screen = log.openLogOnScreen(environment, {
      title, z: z.Z_LAYERS.curtain,
      rows: [...lines.map((line) => new tk.Text(line).size(16).preWrap()), log.logOnRow("Password:", field)],
      actions: [], ok: new tk.Box(),
    });
    field.focus();
    window.field = field;
    await new Promise((done) => setTimeout(done, 1000));
    const { left, top, width, height } = field.measure();
    return JSON.stringify({ left, top, width, height });
  };
  return "ready";
})()`;

/** What `eval` prints is JSON, here of a text. */
function put(title: string, lines: readonly string[]): unknown {
  const text: unknown = JSON.parse(
    browser("eval", `put(${JSON.stringify(title)}, ${JSON.stringify(lines)})`),
  );
  return JSON.parse(String(text));
}

interface Place {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

const work = mkdtempSync(join(tmpdir(), "yore-start-up-"));
mkdirSync(out, { recursive: true });
try {
  const palette = THEME_PALETTES[dark ? "dark" : "light"];
  const { accent } = palette.accents.blue;
  const { window } = palette.colors;
  const rgb = (color: readonly number[], opacity = 1) =>
    `rgba(${color.join(",")},${String(opacity)})`;
  // Plymouth rounds down where Yore rounds: a level more is the same colour.
  const wash = accent.map(
    (part, i) =>
      part * BOOT_LOOK.wash.accentOpacity +
      (window[i] ?? 0) * (1 - BOOT_LOOK.wash.accentOpacity) +
      0.5,
  );
  // One square whose colour goes by x + y; the theme cuts the screen's shape
  // out of it (yore.script).
  const far = `rgb(${window.map((part) => Math.min(255, part + 0.5)).join(",")})`;
  magick(
    "-size", "1024x1024", "xc:",
    "-sparse-color", "barycentric", `0,0 rgb(${wash.join(",")}) 1024,0 ${far} 0,1024 ${far}`,
    "-depth", "8", `PNG32:${join(out, "ground.png")}`,
  ); // prettier-ignore
  const url = `${values.page}/?user=ada&saver=0&welcome=0&renderer=skia`;
  browser("--args", "--mute-audio", "open", url);
  browser("set", "media", dark ? "dark" : "light");
  for (const scale of SCALES) {
    const px = (value: number) => Math.round(value * scale);
    const file = (name: string) => `PNG32:${join(out, `${name}-${String(scale)}.png`)}`;
    browser("set", "viewport", String(VIEW.width), String(VIEW.height), String(scale));
    // A renderer takes the display's scale when it starts.
    browser("open", url);
    for (let tries = 0; ; tries++) {
      Bun.sleepSync(3000);
      try {
        if (browser("eval", HELPER).includes("ready")) break;
      } catch (error) {
        if (tries > 10) throw error;
      }
    }
    const shot = (name: string) => {
      const path = join(work, `${name}.png`);
      browser("screenshot", path);
      return path;
    };
    const cut = (from: string, { left, top, width, height }: Place, name: string) => {
      const [x, y] = [px(left), px(top)];
      const size = `${String(px(left + width) - x)}x${String(px(top + height) - y)}`;
      magick(from, "-crop", `${size}+${String(x)}+${String(y)}`, "+repage", file(name));
    };
    // The window is 432 wide, and its upper edge is the login's.
    const left = (VIEW.width - 432) / 2;
    const top = Math.floor((VIEW.height - LOG_ON_HEIGHT) / 2);
    const head = 99;
    let start = "";
    let field: Place = { left: 0, top: 0, width: 0, height: 0 };
    for (const [name, title] of Object.entries(TITLES)) {
      field = put(title, [" "]) as Place;
      let path = shot(name);
      const [x, y] = [px(field.left + 7), px(field.top + 4)];
      const caret = `${String(px(7))}x${String(px(18))}+${String(x)}+${String(y)}`;
      // It blinks: one that is off leaves a single colour.
      while (run("magick", [path, "-crop", caret, "-format", "%k", "info:"]) === "1") {
        Bun.sleepSync(200);
        path = shot(name);
      }
      if (name === "start") start = path;
      cut(path, { left, top, width: 432, height: head }, `head-${name}`);
    }
    // One row of the window, and its lower edge.
    cut(start, { left, top: top + head + 4, width: 432, height: 1 }, "body");
    const bottom = field.top + field.height + 8 + 6 + 16 + 1;
    cut(start, { left, top: bottom - 1, width: 432, height: 1 }, "foot");
    // The field without its caret, which stands behind what is typed.
    const caret = { left: field.left + 7, top: field.top + 4, width: 7, height: 18 };
    cut(start, caret, "caret");
    const empty = `${String(px(8))}x${String(px(18))}+${String(px(field.left + 30))}+${String(px(caret.top))}`;
    const plain = join(work, "field.png");
    const over = `+${String(px(caret.left))}+${String(px(caret.top))}`;
    const patch = join(work, "empty.png");
    magick(start, "-crop", empty, "+repage", patch);
    magick(start, patch, "-geometry", over, "-composite", plain);
    cut(plain, field, "field");
    const thick = String(Math.max(1, px(1)));
    magick("-size", "1x1", `xc:${rgb(accent, dark ? 0.35 : 0.22)}`, file("shadow"));
    // Scanlines: a clear pixel and a tinted one.
    magick(
      "-size", `1x${String(px(2))}`, "xc:none", "-fill", rgb(accent, BOOT_LOOK.scanlines.accentOpacity),
      "-draw", `rectangle 0,0 0,${String(px(1) - 1)}`, file("lines"),
    ); // prettier-ignore
    // A mark as the login has it, and one that the start has just reached.
    const mark = `${String(px(BOOT_LOOK.ticks.width))}x`;
    magick("-size", mark + thick, `xc:${rgb(accent, BOOT_LOOK.ticks.accentOpacity)}`, file("tick"));
    magick("-size", mark + String(px(2)), `xc:${rgb(accent, 0.85)}`, file("tick-reached"));

    // The letters from the blank to the tilde, a blank between each two.
    const all = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));
    const blank = "\u00a0";
    const lines: string[] = [];
    for (let i = 0; i < all.length; i += ROW)
      lines.push(all.slice(i, i + ROW).join(blank).replaceAll(" ", blank)); // prettier-ignore
    put(TITLES.start, [...lines, "•".repeat(4)]);
    const sheet = shot("letters");
    const cell = (column: number, row: number, size: { width: number; height: number }, down = 0) =>
      [
        "(",
        sheet,
        "-crop",
        `${String(px(size.width))}x${String(px(size.height))}+${String(px(left + LETTER.inset + column * LETTER.advance))}+${String(px(top + head + 18 + row * (LETTER.line + LETTER.gap) + down))}`,
        "+repage",
        ")",
      ] as const;
    magick(
      ...all.flatMap((_, i) => cell(2 * (i % ROW), Math.floor(i / ROW), LETTER)),
      "+append",
      file("glyphs"),
    );
    magick(...cell(0, lines.length, { width: 7, height: 7 }, 7), file("dot"));
  }
} finally {
  spawnSync("bunx", ["agent-browser", "--session", "yore-start-up", "close"]);
  rmSync(work, { recursive: true, force: true });
}
