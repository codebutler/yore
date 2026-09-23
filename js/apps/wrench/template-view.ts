// New From Template — the gallery dialog's body. UI only: a list of the
// samples (sample-catalog.ts) beside the chosen one's description. index.ts
// opens it in the system dialog and opens the pick as a new project.

import {
  Box,
  Icon,
  Label,
  SelectList,
  computed,
  signal,
  foregroundColor as fg,
} from "../../../sdk/gui/toolkit.ts";
import type { SampleEntry } from "./sample-catalog.ts";

export function templateDialogBody(samples: readonly SampleEntry[]): {
  body: Box;
  value: () => SampleEntry | null;
} {
  const chosen = signal<string | null>(samples[0]?.file ?? null);
  const items = signal(
    samples.map((s) => ({ id: s.file, label: s.title, leading: new Icon(s.icon).w(16).h(16) })),
  );
  const current = computed(() => samples.find((s) => s.file === chosen.get()) ?? null);
  const list = new SelectList(items, chosen, {
    onChange: (id) => chosen.set(id),
  })
    .w(200)
    .h(180)
    .scrollY()
    .boxBorder()
    .border(fg(0.35))
    .flexNone();
  const detail = new Box()
    .flexCol()
    .gap(6)
    .w(260)
    .children([
      new Label().weight(700).bindText(computed(() => current.get()?.title ?? "")),
      new Label()
        .preWrap()
        .size(14)
        .color(fg(0.8))
        .bindText(computed(() => current.get()?.description ?? "")),
    ]);
  const body = new Box().flexRow().gap(14).items("start").children([list, detail]);
  return { body, value: () => current.get() };
}
