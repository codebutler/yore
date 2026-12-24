// The Linux desktop with no screen: yore-compositor in a window of a headless
// Weston, drawn in software, with Yore's apps and other programs in it, each a
// process of its own. Runs where the package is installed (packaging/arch), as
// an ordinary user:
//   bun scripts/e2e/linux-desktop.ts [--out <folder for the pictures>]
//
// It holds: the frame Yore draws around another program's window is, pixel for
// pixel, the one its own apps draw; an app that dies takes nothing with it; what
// is typed is in the real file, and in no other when a link gets its folder's
// name; and no frame that drew only a part of the screen differs from one that
// draws all of it.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { bunSqliteFileHost } from "../../sdk/system/files/internal/backends/bun-sqlite-host.ts";
import { pageLines, RICH_TEXT_TREE_HEADER } from "../../sdk/platform/page-text.ts";
import { programDigest } from "../../sdk/system/scripting/internal/script-run.ts";
import { openSharedYoreStore } from "../../shell/platforms/macos-app/shared-store.ts";
import { createNativeStorage } from "../native/storage.ts";

const SIZE = { width: 1280, height: 800 };
const args = process.argv.slice(2);
const out = resolve(args.includes("--out") ? (args[args.indexOf("--out") + 1] ?? "") : tmpdir());
mkdirSync(out, { recursive: true });

const home = mkdtempSync(join(tmpdir(), "yore-home-"));
const runtime = mkdtempSync(join(tmpdir(), "yore-run-"));
chmodSync(runtime, 0o700);
const env: Record<string, string> = {
  PATH: process.env["PATH"] ?? "/usr/bin",
  HOME: home,
  USER: process.env["USER"] ?? "yore",
  LANG: "C.UTF-8",
  XDG_RUNTIME_DIR: runtime,
  XDG_SESSION_TYPE: "wayland",
  XDG_CURRENT_DESKTOP: "Yore",
  LIBGL_ALWAYS_SOFTWARE: "1",
};

const running = new Map<string, ChildProcess>();
/** Starts a program, what it says going to `<out>/<name>.log`. */
function start(name: string, command: string, ...given: string[]): ChildProcess {
  // Emptied now: what an earlier run said must not be taken for this one's.
  writeFileSync(join(out, `${name}.log`), "");
  const log = createWriteStream(join(out, `${name}.log`), { flags: "a" });
  const child = spawn(command, given, { env: { ...env }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  child.once("error", (error) => log.write(String(error)));
  running.set(name, child);
  return child;
}
const said = (name: string) => {
  try {
    return readFileSync(join(out, `${name}.log`), "utf8");
  } catch {
    return "";
  }
};
const alive = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function until<T>(what: string, ask: () => T | null | undefined | false, seconds = 60) {
  const end = performance.now() + seconds * 1000;
  for (;;) {
    const answer = ask();
    if (answer) return answer;
    if (performance.now() > end) throw new Error(`Waited ${String(seconds)} s for ${what}`);
    await sleep(100);
  }
}

interface Picture {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/** What the desktop shows, as its own clients are told. */
function shot(): Picture {
  const { stdout, stderr, status } = spawnSync("grim", ["-t", "ppm", "-"], {
    env,
    maxBuffer: 1 << 26,
  });
  if (status !== 0) throw new Error(`grim: ${stderr.toString()}`);
  const head = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(stdout.subarray(0, 40).toString("latin1"));
  if (!head) throw new Error("grim gave no picture");
  return {
    width: Number(head[1]),
    height: Number(head[2]),
    data: new Uint8Array(stdout.subarray(head[0].length)),
  };
}
const keep = (name: string) => {
  spawnSync("grim", [join(out, `${name}.png`)], { env });
};
const pixel = ({ width, data }: Picture, x: number, y: number) => {
  const at = (y * width + x) * 3;
  return ((data[at] ?? 0) << 16) | ((data[at + 1] ?? 0) << 8) | (data[at + 2] ?? 0);
};

const TASKBAR = 28;
/** Whether the screen above the taskbar, whose clock runs, is the same. */
const same = (a: Picture, b: Picture) => {
  const end = (a.height - TASKBAR) * a.width * 3;
  return Buffer.compare(a.data.subarray(0, end), b.data.subarray(0, end)) === 0;
};

/** The picture once it stops changing. */
async function still(): Promise<Picture> {
  let last = shot();
  for (let equal = 0, turns = 0; equal < 3; turns++) {
    if (turns > 150) throw new Error("The screen never came to rest");
    await sleep(200);
    const next = shot();
    equal = same(next, last) ? equal + 1 : 0;
    last = next;
  }
  return last;
}

interface Rect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

const NEAR = 8;
const near = (a: number, b: number) =>
  [16, 8, 0].every((shift) => Math.abs(((a >> shift) & 255) - ((b >> shift) & 255)) <= NEAR);

/** The window that is in `after` and not in `before`. Its top edge is the
 *  longest line of one colour, nearly: the screen darkens to its corners. */
function windowIn(before: Picture, after: Picture): Rect {
  const { width } = after;
  const height = after.height - TASKBAR;
  const changed = (x: number, y: number) => pixel(before, x, y) !== pixel(after, x, y);
  let best = { left: 0, top: 0, length: 0 };
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; ) {
      let end = x + 1;
      if (changed(x, y))
        while (end < width && changed(end, y) && near(pixel(after, end, y), pixel(after, x, y)))
          end++;
      // The first of those as long: a titlebar has a rule below it too.
      if (end - x > best.length + 2) best = { left: x, top: y, length: end - x };
      x = end;
    }
  // The corners, where two edges meet, are darker than either.
  const left = best.left - 1;
  let bottom = best.top + 1;
  while (
    bottom + 1 < height &&
    near(pixel(after, left, bottom + 1), pixel(after, left, best.top + 1))
  )
    bottom++;
  const right = best.left + best.length;
  if (right - left < 60 || bottom - best.top < 40)
    throw new Error(`No window frame found (${JSON.stringify({ ...best, bottom })})`);
  return { left, top: best.top, right, bottom: bottom + 1 };
}

/** Where a window's frame is and neither its title nor its content: the ends
 *  of the titlebar, the edges, and the shadow around it. */
function framePixels(picture: Picture, at: Rect): number[] {
  const TITLEBAR = 20;
  const BUTTONS = 56;
  const SHADOW = 8;
  const pixels: number[] = [];
  for (let y = at.top - SHADOW; y <= at.bottom + SHADOW; y++)
    for (let x = at.left - SHADOW; x <= at.right + SHADOW; x++) {
      const inside = x > at.left && x < at.right && y > at.top && y < at.bottom;
      const buttons = y - at.top <= TITLEBAR && (x - at.left < BUTTONS || at.right - x < BUTTONS);
      if (!inside || buttons) pixels.push(pixel(picture, x, y));
    }
  return pixels;
}

const results: string[] = [];
function hold(what: string, ok: boolean, detail = "") {
  results.push(`${ok ? "ok  " : "FAIL"} ${what}${detail ? ` (${detail})` : ""}`);
  console.log(results.at(-1));
}

async function stop(name: string, signal: NodeJS.Signals = "SIGTERM"): Promise<void> {
  const child = running.get(name);
  if (!child) return;
  if (alive(child)) child.kill(signal);
  await until(`${name} to end`, () => !alive(child), 20);
  running.delete(name);
}

const desktop = () => {
  const child = running.get("desktop");
  if (!child) throw new Error("The desktop does not run");
  return child;
};

/** Starts a desktop; answers how it looks with nothing open. */
async function begin(): Promise<{ readonly bare: Picture }> {
  delete env["DISPLAY"];
  env["WAYLAND_DISPLAY"] = "outer";
  env["YORE_SKIA_OUTPUT_DAMAGE_VERIFY"] = "1";
  start("desktop", "yore-compositor", "--size", `${String(SIZE.width)}x${String(SIZE.height)}`);
  delete env["YORE_SKIA_OUTPUT_DAMAGE_VERIFY"];
  env["WAYLAND_DISPLAY"] = await until(
    "the desktop's own socket",
    () => / WAYLAND_DISPLAY=(\S+)/.exec(said("desktop"))?.[1],
  );
  await sleep(5000);
  return { bare: await still() };
}

let checked = 0;
let mismatches = 0;
/** Ends the desktop, and counts the frames it checked. */
async function finish(): Promise<void> {
  const child = desktop();
  child.kill("SIGTERM");
  await until("the desktop to end", () => !alive(child), 30);
  running.delete("desktop");
  await sleep(300);
  const found = /(\d+) frames checked, (\d+) mismatches/.exec(said("desktop"));
  checked += Number(found?.[1] ?? 0);
  mismatches += Number(found?.[2] ?? 1);
  if (child.exitCode !== 0)
    hold("the desktop ends when told to", false, String(child.exitCode ?? child.signalCode));
}

/** The welcome windows of a first login open when the computer gets to them,
 *  over what is looked at. */
function skipWelcome(): void {
  const profile = join(home, ".local/share/yore/apps/Profiles/desktop");
  mkdirSync(profile, { recursive: true });
  const storage = createNativeStorage(profile);
  storage.local.set("yore.welcome.disabled", "1");
  storage.dispose();
}

const LETTERS = join(import.meta.dir, "letters.wap");

/** Notes the app as one made here: it starts with no question. */
async function madeHere(app: string): Promise<void> {
  const hash = await programDigest(readFileSync(app, "utf8"));
  const store = openSharedYoreStore(
    join(home, ".local/share/yore/apps"),
    bunSqliteFileHost,
    join(home, ".config/yore"),
  );
  store.preferences.local.set("yore.scripts.written", JSON.stringify([["check", hash]]));
  store.dispose();
}

/** Exchanges what `$A` and `$B` name every 2 ms for `$SECONDS`, and leaves each
 *  where it was. */
const EXCHANGE = `
  import { dlopen } from "bun:ffi";
  const { symbols } = dlopen("libc.so.6", {
    renameat2: { args: ["i32", "cstring", "i32", "cstring", "u32"], returns: "i32" },
  });
  const [a, b] = [process.env.A, process.env.B].map((path) => Buffer.from(path + "\\0"));
  const end = performance.now() + Number(process.env.SECONDS) * 1000;
  let turns = 0;
  for (; performance.now() < end || turns % 2; turns++) {
    if (symbols.renameat2(-100, a, -100, b, 2) !== 0) throw new Error("renameat2 failed");
    Bun.sleepSync(2);
  }
  console.log(turns + " exchanges");`;

/** What a document says: of Page's own form, the words in it. */
function words(document: string): string {
  const saved = readFileSync(document, "utf8");
  return saved.startsWith(RICH_TEXT_TREE_HEADER) ? pageLines(saved, 100).join(" ") : saved;
}

const type = (text: string) => spawnSync("wtype", ["-d", "20", text], { env });

/** Types into a document while its folder and a link beside it, which leads to
 *  another folder with a file of its name, change names all the time. */
async function exchanged(
  app: string,
  name: string,
  content: string,
  command: string,
  ...given: string[]
): Promise<void> {
  const [folder, link] = [join(home, "exchange", app), join(home, "exchange", `${app}-link`)];
  const elsewhere = join(home, ".config", `${app}-check`);
  mkdirSync(folder, { recursive: true });
  mkdirSync(elsewhere, { recursive: true });
  const document = join(folder, name);
  writeFileSync(document, content);
  writeFileSync(join(elsewhere, name), "KEEP");
  symlinkSync(elsewhere, link);
  const child = start(app, command, ...given, document);
  await sleep(9000);
  type("before ");
  await until(`${app} to save`, () => words(document).includes("before"), 20);
  const between = [`A=${folder}`, `B=${link}`, "SECONDS=25"];
  const exchange = start(`${app}-exchange`, "env", ...between, process.execPath, "-e", EXCHANGE);
  for (let word = 1; alive(exchange); word++) {
    type(`w${String(word)} `);
    await sleep(1700);
  }
  running.delete(`${app}-exchange`);
  type("after");
  await sleep(4000);
  keep(`6-${app}`);
  const kept = readFileSync(join(elsewhere, name), "utf8");
  const saved = words(document);
  hold(
    `${app}: nothing is saved where a link in its folder's place leads`,
    exchange.exitCode === 0 && kept === "KEEP" && readdirSync(elsewhere).length === 1,
    `${said(`${app}-exchange`).trim()}; ${JSON.stringify(kept)}`,
  );
  hold(
    `${app}: the document has what was typed`,
    alive(child) && /before w1 .*after/.test(saved),
    JSON.stringify(saved),
  );
  await stop(app, "SIGKILL");
}

async function check(): Promise<void> {
  skipWelcome();
  await madeHere(LETTERS);
  const bus = start(
    "bus",
    "dbus-daemon",
    "--session",
    "--nofork",
    "--nopidfile",
    "--print-address",
  );
  env["DBUS_SESSION_BUS_ADDRESS"] = await until(
    "the session bus",
    () => /^unix:\S+/m.exec(said("bus"))?.[0],
  );
  start(
    "weston",
    "weston",
    "--backend=headless",
    "--renderer=gl",
    "--socket=outer",
    "--idle-time=0",
    "--no-config",
    `--width=${String(SIZE.width)}`,
    `--height=${String(SIZE.height)}`,
    "--shell=kiosk",
  );
  await until("Weston", () => existsSync(join(runtime, "outer")));
  // --- frames ---
  // Each in a desktop of its own, so that both open at the same place, in the
  // same size.
  let { bare } = await begin();
  keep("1-desktop");
  // grim takes the older way when this one fails, and says nothing.
  const pictures = spawnSync("grim", ["/dev/null"], {
    env: { ...env, WAYLAND_DEBUG: "1" },
    encoding: "utf8",
  });
  hold(
    "a program takes a picture of the screen through ext_image_copy_capture",
    pictures.status === 0 && /ext_image_copy_capture_frame_v1#\d+\.ready/.test(pictures.stderr),
  );
  start("glyphs", "yore-glyphs");
  await until("Glyphs' window", () => !same(shot(), bare));
  await sleep(4000);
  const withOwn = await still();
  keep("2-own-frame");
  const ownAt = windowIn(bare, withOwn);
  await stop("glyphs", "SIGKILL");
  await finish();
  ({ bare } = await begin());
  start(
    "foot",
    "foot",
    `--window-size-pixels=${String(ownAt.right - ownAt.left - 1)}x${String(ownAt.bottom - ownAt.top - 21)}`,
    "--override=resize-by-cells=no",
    "--override=pad=0x0",
    "sleep",
    "600",
  );
  await until("foot's window", () => !same(shot(), bare));
  await sleep(2000);
  const withFoot = await still();
  keep("3-other-frame");
  const footAt = windowIn(bare, withFoot);
  const own = framePixels(withOwn, ownAt);
  const drawn = framePixels(withFoot, footAt);
  const differ = own.filter((colour, index) => colour !== drawn[index]).length;
  hold(
    "the frame around another program's window is the one Yore's apps draw",
    differ === 0 && own.length === drawn.length,
    `${String(differ)} of ${String(own.length)} pixels differ; an app at ${JSON.stringify(ownAt)}, foot at ${JSON.stringify(footAt)}`,
  );
  await stop("foot");
  start("calc", "yore-calc");

  // --- processes ---
  const document = join(home, "note.txt");
  writeFileSync(document, "");
  const text = start("text", "yore-text", document);
  start("terminal", "yore-terminal");
  start("foot2", "foot", "sleep", "600");
  const x11 = /DISPLAY=(:\d+)/.exec(said("desktop"))?.[1];
  if (x11) {
    env["DISPLAY"] = x11;
    start("xterm", "xterm", "-e", "sleep", "600");
  }
  await sleep(9000);
  keep("4-programs");
  const programs = ["calc", "text", "terminal", "foot2", ...(x11 ? ["xterm"] : [])];
  const ids = programs.map((name) => running.get(name)?.pid);
  hold(
    "every program is a process of its own, X11's too",
    programs.length === 5 &&
      new Set(ids).size === programs.length &&
      programs.every((name) => {
        const child = running.get(name);
        return child !== undefined && alive(child);
      }),
    programs.map((name, index) => `${name} ${String(ids[index])}`).join(", "),
  );
  running.get("calc")?.kill("SIGKILL");
  await sleep(1500);
  const others = programs.filter((name) => name !== "calc");
  hold(
    "an app that is killed takes nothing with it",
    alive(desktop()) &&
      others.every((name) => {
        const child = running.get(name);
        return child !== undefined && alive(child);
      }) &&
      shot().width === SIZE.width,
  );
  running.delete("calc");

  // --- a real file ---
  for (const name of ["terminal", "foot2", "xterm"]) await stop(name);
  await sleep(1500);
  const line = "typed into a real file";
  const typed = spawnSync("wtype", ["-d", "20", line], { env, encoding: "utf8" });
  await sleep(500);
  spawnSync("wtype", ["-M", "ctrl", "s", "-m", "ctrl"], { env });
  await sleep(2500);
  keep("5-typed");
  hold(
    "what is typed into Text is in the file",
    readFileSync(document, "utf8").includes(line),
    `${JSON.stringify(readFileSync(document, "utf8"))} ${typed.stderr}`,
  );
  hold("Text still runs", alive(text));

  // --- a document's folder ---
  await stop("text", "SIGKILL");
  await exchanged("text", "settings", "", "yore-text");
  await exchanged("page", "settings", "<p></p>", "yore-page");
  await exchanged("letters", "settings.letter", "", "yore-wap", LETTERS);

  // --- damage ---
  await finish();
  hold(
    "no frame that drew a part of the screen differs from a whole one",
    checked > 0 && mismatches === 0,
    `${String(checked)} frames checked, ${String(mismatches)} mismatches`,
  );
  await stop("weston");
  bus.kill();
}

try {
  await check();
} catch (error) {
  hold("the check ran to its end", false, error instanceof Error ? error.message : String(error));
  if (running.has("desktop")) keep("failed");
} finally {
  for (const child of running.values()) child.kill("SIGKILL");
}
const failed = results.filter((line) => line.startsWith("FAIL"));
console.log(
  failed.length ? `${String(failed.length)} failed` : `all ${String(results.length)} held`,
);
process.exit(failed.length ? 1 : 0);
