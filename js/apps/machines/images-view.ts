// images-view.ts — the "Disk Images" sheet (issue #605): every OS image the
// machines image store holds, with its size, state (Downloaded / Partial) and
// a per-row Remove. Opened from the manager toolbar; index.ts owns the store
// calls (list/remove) and writes the `rows` signal. Removing here is the same
// operation as deleting the image's folder in Filer (moveToTrash) — the next
// boot of a machine that needs the image re-offers the download.

import {
  RWindow as Window,
  RBox as Box,
  RSpan as Span,
  RIcon as Icon,
  RButton as Button,
  REmptyState as EmptyState,
  rForeground as fg,
  rSuccess as success,
  retainedEach as each,
} from "../../../sdk/gui/toolkit.ts";
import { signal, computed, type Signal } from "../../../sdk/gui/reactive.ts";
import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import { mountView } from "../../../sdk/gui/view.ts";
import { fmtMem } from "./store.ts";
import type { InstalledImageRow } from "./image-store.ts";

export interface ImagesViewHandle {
  root: Window;
  rows: Signal<InstalledImageRow[]>;
  dispose(): void;
}

export interface ImagesViewOpts {
  onRemove: (row: InstalledImageRow) => void;
  onClose: () => void;
}

function imagesView(chrome: WindowChrome, opts: ImagesViewOpts): Omit<ImagesViewHandle, "dispose"> {
  const rows = signal<InstalledImageRow[]>([]);

  const list = each<InstalledImageRow>(rows, (row) => {
    const state = row.complete
      ? new Span("Downloaded").color(success()).size(13)
      : new Span(`Partial — ${fmtMem(row.bytesPresent)} of ${fmtMem(row.size)}`)
          .opacity(0.7)
          .size(13);
    return new Box()
      .flexRow()
      .items("center")
      .gap(10)
      .padX(10)
      .padY(8)
      .borderBottom(fg(0.08), 1)
      .child(new Icon("hdd").w(20).h(20).flexNone())
      .child(
        new Box()
          .flexCol()
          .gap(2)
          .minW(0)
          .grow()
          .child(new Span(row.name).weight(700).ellipsis())
          .child(state),
      )
      .child(new Span(fmtMem(row.size)).flexNone().opacity(0.8).nowrap())
      .child(
        new Button()
          .text("Remove")
          .flexNone()
          .minW(0)
          .padX(10)
          .padY(2)
          .onClick(() => opts.onRemove(row)),
      );
  });

  const empty = new EmptyState(
    "No disk images downloaded — a machine that needs one offers the download on Start.",
    { overlay: true },
  ).bindVisible(computed(() => rows.get().length === 0));

  const body = new Box().grow().minH(0).relative().scroll();
  body.children([list, empty]);

  const closeBtn = new Button().text("Close").minW(76).padX(14).padY(3).onClick(opts.onClose);
  const foot = new Box().flexRow().justify("end").gap(8).padX(10).padY(8).borderTop(fg(0.15));
  foot.child(closeBtn);

  const root = new Window(chrome).fill().minH(0);
  root.children([body, foot]);

  return { root, rows };
}

export function buildImagesView(chrome: WindowChrome, opts: ImagesViewOpts): ImagesViewHandle {
  return mountView(chrome, () => imagesView(chrome, opts));
}
