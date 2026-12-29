// What the user is asked about the screen: what to share of it, which part to
// take a picture of, whether a program may.
import {
  Box,
  Canvas,
  Icon,
  ListView,
  signal,
  Surface,
  Text,
  type ListViewItem,
} from "../../../sdk/gui/toolkit.ts";
import { mirrorWindowOnCanvas, stopCanvasMirror } from "../../../sdk/gui/canvas-surface.ts";
import { SelectionMarquee } from "../../../sdk/gui/desktop.ts";
import type { DesktopRect } from "../../../sdk/platform/desktop-area.ts";
import type { UiEnvironment } from "../../../sdk/platform/ui-environment.ts";
import type { WidgetId } from "../../../sdk/platform/renderer/widget-id-contract.ts";
import { Z_LAYERS } from "../../../sdk/platform/z-bands.ts";
import { askToAllow, type NeverAgain } from "../../../sdk/system/dialog/internal/ask-to-allow.ts";
import { markPermission } from "../../../sdk/system/dialog/internal/permission-questions.ts";
import { isLockKey } from "./lock.ts";

/** Something there can be a picture of, as the user picks it. */
export interface Offered {
  readonly id: string;
  readonly label: string;
  readonly icon: string;
  /** The window it is, for a small live picture of it. */
  readonly root: WidgetId | null;
}

const LIST_WIDTH = 184;
const GAP = 12;
const PREVIEW_WIDTH = 210;
const PREVIEW_HEIGHT = 170;

/** Asks which of `offered` a program may see; null when the user wants none. */
export async function askWhat(options: {
  readonly title: string;
  readonly message: string;
  readonly okLabel: string;
  readonly offered: readonly Offered[];
  readonly signal?: AbortSignal;
  readonly neverAgain?: NeverAgain | undefined;
}): Promise<string | null> {
  const chosen = signal<string | null>(options.offered[0]?.id ?? null);
  const preview = new Canvas();
  const frame = new Box()
    .w(PREVIEW_WIDTH)
    .h(PREVIEW_HEIGHT)
    .flexCol()
    .items("center")
    .justify("center");
  const whole = new Icon("px-monitor").size(48);
  frame.child(preview).child(whole);
  const show = (id: string) => {
    chosen.set(id);
    stopCanvasMirror(preview);
    const root = options.offered.find((each) => each.id === id)?.root ?? null;
    const shown =
      root !== null && mirrorWindowOnCanvas(preview, root, PREVIEW_WIDTH, PREVIEW_HEIGHT) !== null;
    preview.visible(shown);
    whole.visible(!shown);
  };
  const list = new ListView(
    options.offered.map(
      ({ id, label, icon }): ListViewItem => ({ id, label, leading: new Icon(icon) }),
    ),
  )
    .bindValue(chosen)
    .onChange((id) => {
      show(String(id));
    })
    .w(LIST_WIDTH)
    .h(PREVIEW_HEIGHT);
  const body = new Box()
    .flexCol()
    .gap(10)
    .child(new Text(options.message).w(LIST_WIDTH + GAP + PREVIEW_WIDTH))
    .child(new Box().flexRow().gap(GAP).items("start").child(list).child(frame));
  const allowed = askToAllow({
    title: options.title,
    body,
    agree: options.okLabel,
    refuse: "Cancel",
    neverAgain: options.neverAgain,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (chosen.get() !== null) show(chosen.get() ?? "");
  return (await allowed) ? chosen.get() : null;
}

/** Has the user drag over a part of the desktop, or press one place on it
 *  (`point`); null when they press Escape, or `signal` calls it off. */
export function askWhere(
  environment: UiEnvironment,
  options: { readonly point: boolean; readonly signal?: AbortSignal },
): Promise<DesktopRect | null> {
  const { signal: calledOff } = options;
  if (calledOff?.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    let from: { x: number; y: number } | null = null;
    const marquee = new SelectionMarquee().visible(false);
    const cover = new Surface({ shadow: false })
      .fixed()
      .inset(0)
      .z(Z_LAYERS.menu)
      .cursor("crosshair")
      .child(marquee);
    const withdraw = () => {
      end(null);
    };
    const end = (answer: DesktopRect | null) => {
      calledOff?.removeEventListener("abort", withdraw);
      forget();
      cover.dispose();
      resolve(answer);
    };
    const forget = environment.services.keyboard.push("screen-area", (key) => {
      if (key.kind === "down" && key.key === "Escape") end(null);
      // A program may ask for this at any moment, and not keep the user from
      // locking the screen.
      return !isLockKey(key);
    });
    const rect = (to: { x: number; y: number }, start: { x: number; y: number }) => ({
      left: Math.min(start.x, to.x),
      top: Math.min(start.y, to.y),
      width: Math.abs(to.x - start.x),
      height: Math.abs(to.y - start.y),
    });
    cover.onPointer((event) => {
      const at = { x: event.clientX, y: event.clientY };
      if (event.phase === "down") {
        if (event.button !== 0) {
          end(null);
          return;
        }
        if (options.point) {
          end({ left: at.x, top: at.y, width: 1, height: 1 });
          return;
        }
        from = at;
        cover.capturePointer(event.pointerId);
      } else if (event.phase === "move" && from) {
        const now = rect(at, from);
        marquee.visible(true).frame(now.left, now.top, now.width, now.height);
      } else if (event.phase === "up" && from) {
        const picked = rect(at, from);
        // A press that went nowhere is no area.
        end(picked.width >= 2 && picked.height >= 2 ? picked : null);
      }
    });
    // A program is given what is picked; the user's own picture is anybody's.
    if (calledOff) void markPermission(cover, cover.id);
    cover.open(environment);
    calledOff?.addEventListener("abort", withdraw);
  });
}
