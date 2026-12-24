// Pictures of the screen: taken with the keyboard, or by a program that asks
// (capture-portal.ts), and the screens and windows being shared now. The
// portal shares nothing the user did not pick, and what it shares stands in
// the tray.
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { Menu, Color } from "../../../sdk/gui/toolkit.ts";
import { encodePixels } from "../../../sdk/platform/pixel-encoding.ts";
import type { DesktopRect } from "../../../sdk/platform/desktop-area.ts";
import type { CastPixels, PipeWireCast } from "../../../sdk/platform/native/linux/cast.ts";
import type { WidgetId } from "../../../sdk/platform/renderer/widget-id-contract.ts";
import { now } from "../../../sdk/std/time.ts";
import { copyImage } from "../../../sdk/system/clipboard.ts";
import type { NeverAgain } from "../../../sdk/system/dialog/internal/ask-to-allow.ts";
import { notify } from "../../../sdk/system/notify.ts";
import type { TrayIconSpec } from "../../../sdk/system/tray.ts";
import type { Offered } from "./capture-view.ts";
import type { AskingProgram, ProgramQuestions } from "./program-questions.ts";
import type { PictureSource, ScreenPixels } from "./screen-pixels.ts";

const FPS = 30;
/** How often a shared picture is looked after: whether anyone reads it, and
 *  whether what it is of is still there. */
const LOOK_MS = 100;

export interface CaptureWindow {
  readonly root: WidgetId;
  readonly title: string;
  place(): DesktopRect | null;
  /** Whether it is still open. */
  open(): boolean;
}

export interface CaptureScreen {
  readonly name: string;
  readonly label: string;
  area(): DesktopRect | null;
}

export interface CaptureOptions {
  readonly pixels: ScreenPixels;
  readonly folder: string;
  screens(): readonly CaptureScreen[];
  windows(): readonly CaptureWindow[];
  activeWindow(): CaptureWindow | null;
  locked(): boolean;
  openCast(size: { width: number; height: number }, fps: number): Promise<PipeWireCast>;
  ask(options: {
    title: string;
    message: string;
    okLabel: string;
    offered: readonly Offered[];
    signal?: AbortSignal;
    neverAgain?: NeverAgain | undefined;
  }): Promise<string | null>;
  /** When a program may have the user asked. */
  readonly questions: ProgramQuestions;
  askWhere(options: { point: boolean; signal?: AbortSignal }): Promise<DesktopRect | null>;
  openFile(path: string): void;
  readonly tray: { add(icon: TrayIconSpec): void; remove(id: string): void };
}

/** A screen or window a program reads. */
export interface Share {
  /** What it is of, by a name that a screen keeps. */
  readonly id: string;
  readonly node: number;
  readonly kind: "screen" | "window";
  /** Its size, and place on the desktop, in the desktop's pixels. */
  readonly area: DesktopRect;
  /** Where that is now; null while it is nowhere. */
  place(): DesktopRect | null;
  stop(): void;
}

export interface Capture {
  /** The user's own picture: all of it, a part they drag over, or the window
   *  they are in. */
  print(what: "all" | "part" | "window"): void;
  /** A picture for a program; the file it is in, or null when the user wants
   *  none. */
  picture(options: {
    readonly choose: boolean;
    readonly program: AskingProgram;
    readonly signal: AbortSignal;
  }): Promise<string | null>;
  /** The colour of a place the user presses, each channel 0 to 1. */
  color(options: {
    readonly program: AskingProgram;
    readonly signal: AbortSignal;
  }): Promise<readonly [number, number, number] | null>;
  /** Asks what to share with `program` and shares it; null when nothing. */
  share(options: {
    readonly program: AskingProgram;
    readonly screens: boolean;
    readonly windows: boolean;
    readonly pointer: boolean;
    /** The `id` of what is shared without asking, if it is there. */
    readonly again?: string;
    readonly signal: AbortSignal;
    readonly ended: () => void;
  }): Promise<Share | null>;
  /** A picture for a program outside any sandbox, which asks nobody: of a
   *  part of the desktop, now or when it next changes. Null while the screen
   *  is locked, or when that part is not all there. */
  grab(
    options: { readonly area: DesktopRect; readonly pointer: boolean; readonly changed: boolean },
    heard: (pixels: CastPixels | null) => void,
  ): void;
  dispose(): void;
}

const two = (value: number) => String(value).padStart(2, "0");

/** `Screenshot 2026-12-22 at 07.24.10.png`. */
export function pictureName(at: Date): string {
  const day = `${String(at.getFullYear())}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  return `Screenshot ${day} at ${two(at.getHours())}.${two(at.getMinutes())}.${two(at.getSeconds())}.png`;
}

export function createCapture(options: CaptureOptions): Capture {
  const { pixels } = options;
  /** What is shared, and the name of the program that reads it. */
  const shares = new Map<Share, string>();
  /** Ends the pictures that wait for the screen to change. */
  const waiting = new Set<() => void>();

  const areaOf = (screen: CaptureScreen): PictureSource => ({
    kind: "area",
    area: () => screen.area(),
  });
  const windowOf = (win: CaptureWindow): PictureSource => ({
    kind: "window",
    root: win.root,
    place: () => win.place(),
  });
  const everything = (): PictureSource => ({
    kind: "area",
    area() {
      const areas = options.screens().flatMap((screen) => screen.area() ?? []);
      if (!areas.length) return null;
      const left = Math.min(...areas.map((each) => each.left));
      const top = Math.min(...areas.map((each) => each.top));
      return {
        left,
        top,
        width: Math.max(...areas.map((each) => each.left + each.width)) - left,
        height: Math.max(...areas.map((each) => each.top + each.height)) - top,
      };
    },
  });

  const offers = (screens: boolean, windows: boolean) => {
    const found = new Map<
      string,
      {
        offered: Offered;
        source: PictureSource;
        win: CaptureWindow | null;
        area(): DesktopRect | null;
      }
    >();
    const all = options.screens();
    if (screens)
      for (const screen of all)
        found.set(`screen:${screen.name}`, {
          offered: {
            id: `screen:${screen.name}`,
            label: all.length > 1 ? screen.label : "Whole Screen",
            icon: "px-monitor",
            root: null,
          },
          source: areaOf(screen),
          win: null,
          area: () => screen.area(),
        });
    if (windows)
      for (const win of options.windows())
        found.set(`window:${String(win.root)}`, {
          offered: {
            id: `window:${String(win.root)}`,
            label: win.title,
            icon: "px-window-frame",
            root: win.root,
          },
          source: windowOf(win),
          win,
          area: () => win.place(),
        });
    return found;
  };

  /** Asks which of `found` a program may have; null when none. */
  async function pick<Found extends { readonly offered: Offered }>(
    found: ReadonlyMap<string, Found>,
    program: AskingProgram,
    signal: AbortSignal,
    asked: { readonly title: string; readonly message: string; readonly okLabel: string },
  ): Promise<Found | null> {
    const id = await options.questions.ask(program, signal, async (neverAgain) => {
      if (options.locked()) return null;
      const offered = [...found.values()].map((each) => each.offered);
      return (await options.ask({ ...asked, offered, signal, neverAgain })) ?? false;
    });
    return typeof id === "string" && !signal.aborted ? (found.get(id) ?? null) : null;
  }

  /** Takes one and keeps it as a file of the user's. */
  async function keep(source: PictureSource): Promise<{ path: string; png: Uint8Array } | null> {
    const taken = await pixels.still(source, { pointer: false });
    if (!taken) return null;
    const { width, height, data } = taken;
    const blob = await encodePixels(
      { width, height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length) },
      { type: "image/png" },
    );
    const png = new Uint8Array(await blob.arrayBuffer());
    mkdirSync(options.folder, { recursive: true });
    const name = pictureName(new Date(now()));
    for (let copy = 1; ; copy++) {
      const path = join(
        options.folder,
        copy === 1 ? name : name.replace(/\.png$/, ` ${String(copy)}.png`),
      );
      try {
        writeFileSync(path, png, { flag: "wx" });
        return { path, png };
      } catch (error) {
        if ((error as { code?: unknown }).code !== "EEXIST") throw error;
      }
    }
  }

  async function print(what: "all" | "part" | "window") {
    let source = everything();
    if (what === "window") {
      const active = options.activeWindow();
      if (active) source = windowOf(active);
    } else if (what === "part") {
      const area = await options.askWhere({ point: false });
      if (!area) return;
      source = { kind: "area", area: () => area };
    }
    const kept = await keep(source);
    if (!kept) return;
    await copyImage(kept.png);
    notify(
      `In ${basename(options.folder)}, and on the clipboard.`,
      { title: "Screenshot saved", actions: ["Open", "Show Folder"] },
      (action) => {
        options.openFile(action === "Open" ? kept.path : options.folder);
      },
    );
  }

  function tell() {
    if (!shares.size) {
      options.tray.remove("screen-share");
      return;
    }
    const [name = ""] = shares.values();
    const more = shares.size > 1 ? ` and ${String(shares.size - 1)} more` : "";
    const windows = [...shares.keys()].every(({ kind }) => kind === "window");
    const what = windows ? "A window" : "Your screen";
    const label = `${what} is shared with ${name}${more}`;
    options.tray.add({
      id: "screen-share",
      icon: "px-video",
      label,
      color: Color.danger,
      attention: true,
      menu: new Menu(label).add(
        new Menu("Stop Sharing").onClick(() => {
          for (const share of shares.keys()) share.stop();
        }),
      ),
    });
  }

  return {
    print(what) {
      if (options.locked()) return;
      print(what).catch((error: unknown) => {
        notify(
          `Couldn't take a screenshot: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    },
    async picture({ choose, program, signal }) {
      if (options.locked()) return null;
      if (!choose) return (await keep(everything()))?.path ?? null;
      const picked = await pick(offers(true, true), program, signal, {
        title: "Take a Screenshot",
        message: `What should ${program.name} get a picture of?`,
        okLabel: "Take Screenshot",
      });
      return picked ? ((await keep(picked.source))?.path ?? null) : null;
    },
    async color({ program, signal }) {
      const at = await options.questions.ask(program, signal, async () =>
        options.locked() ? null : ((await options.askWhere({ point: true, signal })) ?? false),
      );
      if (!at || signal.aborted) return null;
      const taken = await pixels.still({ kind: "area", area: () => at }, { pointer: false });
      const [red, green, blue] = taken?.data ?? [];
      return red === undefined || green === undefined || blue === undefined
        ? null
        : [red / 255, green / 255, blue / 255];
    },
    async share({ program, screens, windows, pointer, again: last, signal, ended }) {
      if (options.locked()) return null;
      const found = offers(screens, windows);
      const picked =
        (last === undefined || signal.aborted ? undefined : found.get(last)) ??
        (await pick(found, program, signal, {
          title: "Share Your Screen",
          message: `What do you want to share with ${program.name}?`,
          okLabel: "Share",
        }));
      if (!picked) return null;
      const { source, win } = picked;
      const first = await pixels.still(source, { pointer });
      const area = picked.area();
      if (!first || !area) return null;
      const cast = await options.openCast(first, FPS);
      let following: { again(): void; stop(): void } | null = null;
      let over = false;
      // Not what is behind the lock screen, whatever was shared.
      const hidden = () => win !== null && options.locked();
      const push = (shown: CastPixels) => {
        // One nobody took is wanted again: the reader just came, or every
        // buffer was still being read.
        if (!hidden() && !cast.push(shown)) again = true;
      };
      let again = false;
      const look = setInterval(() => {
        const state = cast.state();
        if (state === "over" || (win ? !win.open() : !picked.area())) {
          share.stop();
          return;
        }
        const wanted = state === "read" && !hidden();
        if (wanted && !following) following = pixels.follow(source, { pointer, fps: FPS }, push);
        else if (!wanted && following) {
          following.stop();
          following = null;
        } else if (again) {
          again = false;
          following?.again();
        }
      }, LOOK_MS);
      const share: Share = {
        id: picked.offered.id,
        node: cast.node,
        kind: win ? "window" : "screen",
        area,
        place: () => picked.area(),
        stop() {
          if (over) return;
          over = true;
          clearInterval(look);
          following?.stop();
          cast.close();
          shares.delete(share);
          tell();
          ended();
        },
      };
      shares.set(share, program.name);
      tell();
      signal.addEventListener(
        "abort",
        () => {
          share.stop();
        },
        { once: true },
      );
      if (signal.aborted) share.stop();
      return share;
    },
    grab({ area, pointer, changed }, heard) {
      if (options.locked()) {
        heard(null);
        return;
      }
      const source: PictureSource = { kind: "area", area: () => (options.locked() ? null : area) };
      if (changed) {
        const stop = pixels.next(source, { pointer }, (taken) => {
          waiting.delete(stop);
          heard(taken);
        });
        waiting.add(stop);
        return;
      }
      pixels.still(source, { pointer }).then(heard, () => {
        heard(null);
      });
    },
    dispose() {
      for (const stop of waiting) stop();
      for (const share of shares.keys()) share.stop();
    },
  };
}
