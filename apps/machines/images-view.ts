// images-view.ts — the "Disk Images" sheet (issue #605): every OS image the
// machines image store holds, with its size, state (Downloaded / Partial) and
// a per-row Remove. Opened from the manager toolbar; index.ts owns the store
// calls (list/remove) and writes the `rows` signal. Removing here is the same
// operation as deleting the image's folder in Filer (moveToTrash) — the next
// boot of a machine that needs the image re-offers the download.

import {
  Box,
  Icon,
  Button,
  EmptyState,
  foregroundColor as fg,
  successColor as success,
  each,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { signal, computed, type Signal } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountView, type MountedView } from "../../sdk/gui/view.ts";
import { fmtMem } from "./store.ts";
import type { InstalledImageRow } from "./image-store.ts";

export type ImagesViewHandle = MountedView<ImagesViewControls>;

interface ImagesViewControls {
  root: Window;
  rows: Signal<InstalledImageRow[]>;
}

export interface ImagesViewOpts {
  onRemove: (row: InstalledImageRow) => unknown;
  onClose: () => unknown;
}

function imagesView(window: Window, opts: ImagesViewOpts): ImagesViewControls {
  const rows = signal<InstalledImageRow[]>([]);

  const list = each<InstalledImageRow>(rows, (row) => {
    const state = row.complete
      ? new Text("Downloaded").style("inline").foreground(success()).size(13)
      : new Text(`Partial — ${fmtMem(row.bytesPresent)} of ${fmtMem(row.size)}`)
          .style("inline")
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
          .child(new Text(row.name).style("inline").weight(700).ellipsis())
          .child(state),
      )
      .child(new Text(fmtMem(row.size)).style("inline").flexNone().opacity(0.8).nowrap())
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

  const root = window;
  root.fill().minH(0).children([body, foot]);

  return { root, rows };
}

export function buildImagesView(window: Window, opts: ImagesViewOpts): ImagesViewHandle {
  return mountView(window, () => imagesView(window, opts));
}
