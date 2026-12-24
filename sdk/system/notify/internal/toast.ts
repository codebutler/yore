// Shared toast composition for public notifications and guest D-Bus notices.
import { desktopEnvironment } from "../../environment/internal/ui-environment.ts";
import {
  Box,
  Button,
  Icon,
  accentColor as accent,
  dangerColor as danger,
  foregroundColor as fg,
  buttonColor as bgButton,
  windowColor as bgWindow,
  rgbColor as rgb,
  Text,
} from "../../../gui/toolkit.ts";
import { Surface } from "../../../gui/floating.ts";
import type { GlyphSpec } from "../../../platform/renderer/glyph-contract.ts";
import { desktopWorkArea } from "../../../platform/desktop-area.ts";
import { onScreensChange } from "../../../platform/screens.ts";
import { Z_LAYERS } from "../../../platform/z-bands.ts";
import { on } from "../../bus.ts";
import { TOPIC_EDGE } from "../../windows/internal/edge-topic.ts";

let container: Surface | null = null;
let toastCount = 0;

function ensureContainer(): Surface {
  if (container) return container;
  const environment = desktopEnvironment();
  // A Surface: on a canvas desktop only windows and surfaces take presses.
  const surface = new Surface({ shadow: false })
    .fixed()
    .z(Z_LAYERS.notification)
    .flexCol()
    .gap(8)
    .items("end")
    .pointerEvents("none");
  // In the corner, beside the taskbar: they lie under it.
  const place = () => {
    const { width, height } = environment.services.geometry.read();
    const work = desktopWorkArea({ left: width - 1, top: height - 1, width: 1, height: 1 });
    surface
      .right(12 + (work ? width - work.left - work.width : 0))
      .bottom(16 + (work ? height - work.top - work.height : 28));
  };
  place();
  surface.own(on(TOPIC_EDGE, place));
  surface.own(onScreensChange(place));
  container = surface.open(environment);
  return container;
}

export function actionRow(
  actions: readonly string[],
  onAction: ((label: string, index: number) => void) | undefined,
  dismiss: (reason: NotificationCloseReason) => void,
): Box {
  const row = new Box().flexRow().gap(6).justify("end").mT(8);
  for (const [index, label] of actions.entries()) {
    row.child(
      new Button()
        .text(label)
        .padY(2)
        .padX(10)
        .foreground(fg())
        .background(bgButton())
        .border(fg(0.35))
        .onClick(() => {
          onAction?.(label, index);
          dismiss(2);
          return { type: "consume" };
        }),
    );
  }
  return row;
}

export type NotificationCloseReason = 1 | 2 | 3;

/** A picture beside a notice: an icon, or the shape of one that takes the
 *  text's colour. */
export type ToastPicture = GlyphSpec | { readonly mask: string };

/** A place for a picture, `size` pixels each way; none while it has none. */
function frame(size: number) {
  const slot = new Box().flexNone().hidden();
  let shown: Box | Icon | null = null;
  return {
    slot,
    show(picture: ToastPicture) {
      const before = shown;
      shown =
        typeof picture === "object" && "mask" in picture
          ? new Box().w(size).h(size).mask(picture.mask)
          : new Icon(picture, { box: size, icon: size });
      slot.replaceChildren([shown]).hidden(false);
      before?.dispose();
    },
  };
}

export function buildToast(
  opts: {
    title?: string;
    /** Who says it, above everything else. */
    from?: { readonly name: string; readonly icon: ToastPicture | null };
    tone?: "critical";
    onClose?: (reason: NotificationCloseReason) => void;
    onClick?: () => void;
  } = {},
): {
  toast: Box;
  body: Text;
  dismiss: (reason: NotificationCloseReason) => void;
  /** The sender's icon, once it is there. */
  icon: (picture: ToastPicture) => void;
  /** A picture beside the text, once it is there. */
  picture: (picture: ToastPicture) => void;
} {
  const host = ensureContainer();
  const toast = new Box()
    .minW(180)
    .maxW(320)
    .padY(8)
    .padX(12)
    .background(bgWindow())
    .foreground(fg())
    .border(opts.tone === "critical" ? danger() : fg(0.35))
    .shadow(rgb(0, 0, 0, 0.25), 2, 2, 0)
    .uiFont()
    .size(14)
    .lineHeight(1.35)
    .pointerEvents("auto")
    .cursor("pointer")
    .opacity(0)
    .translate(0, 6)
    .motion(["opacity", "transform"], 150);
  // The native toast title was a block-level div. Keep that geometry here;
  // Bold is inline by default because most app copy composes it into a line.
  const words = opts.from ? new Box().grow().minW(0) : toast;
  const mark = frame(16);
  const beside = frame(48);
  if (opts.from) {
    mark.show(opts.from.icon ?? "px-app");
    toast
      .child(
        new Box()
          .flexRow()
          .items("center")
          .gap(6)
          .mB(4)
          .foreground(fg(0.65))
          .children([mark.slot, new Text(opts.from.name).minW(0).nowrap().ellipsis()]),
      )
      .child(new Box().flexRow().items("start").gap(10).children([beside.slot, words]));
  }
  // A program's one title may be its name.
  if (opts.title && opts.title !== opts.from?.name)
    words.child(new Text(opts.title).style("bold").display("block").mB(2).foreground(accent()));
  const body = new Text().style("inline").preWrap();
  words.child(body);
  host.child(toast);
  toastCount++;

  let dismissed = false;
  const dismiss = (reason: NotificationCloseReason): void => {
    if (dismissed) return;
    dismissed = true;
    opts.onClose?.(reason);
    toast.opacity(0).translate(0, 6);
    setTimeout(() => {
      toast.dispose();
      toastCount--;
      if (toastCount === 0 && container) {
        container.close();
        container = null;
      }
    }, 200);
  };

  toast.onClick(() => {
    opts.onClick?.();
    dismiss(2);
  });
  toast.own(desktopEnvironment().services.scheduler.frame(() => toast.opacity(1).translate(0, 0)));
  return {
    toast,
    body,
    dismiss,
    icon(picture) {
      if (!dismissed) mark.show(picture);
    },
    picture(picture) {
      if (!dismissed) beside.show(picture);
    },
  };
}
