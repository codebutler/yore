// The Print dialog of every program that prints here: Yore's own open it in
// their own process, and the desktop's portal opens it for others. It shows
// and asks; what a page looks like is the document's to say, and printing is
// whoever's asked.
import {
  Box,
  Button,
  Checkbox,
  Color,
  computed,
  dangerColor as danger,
  effect,
  foregroundColor as fg,
  FormRow,
  Icon,
  Input,
  Select,
  signal,
  Text,
  type Widget,
  type Window,
} from "../../../../sdk/gui/toolkit.ts";
import { COMMON_PAPERS, papersOf } from "../../../../sdk/platform/papers.ts";
import {
  parsePages,
  startPaper,
  type PrintChoice,
  type Printer,
  type PrintingHost,
} from "../../../../sdk/platform/printing.ts";
import type { ReadSignal } from "../../../../sdk/std/signal.ts";
import { customDialog } from "../../../../sdk/system/dialog.ts";
import { dispatchUrl } from "../../../../sdk/system/urls.ts";

/** The pages a document has for one choice of paper. */
export interface PrintedDocument {
  readonly count: number;
  /** A page's width by its height. */
  readonly shape: number;
  /** Page `index` (from 0) as a picture `width` px wide. */
  picture(index: number, width: number): Widget;
}

export interface PrintDialogOptions {
  readonly host: Pick<PrintingHost, "lastChoice" | "regionPaper">;
  /** Null until the printers are known. */
  readonly printers: ReadSignal<readonly Printer[] | null>;
  /** Which way the program's pages lie. */
  readonly orientation?: PrintChoice["orientation"];
  /** Lays the document out for a paper; null when there is none to show yet
   *  (a program that draws its pages only once it knows the paper). */
  readonly document:
    | ((choice: Pick<PrintChoice, "paper" | "orientation">) => Promise<PrintedDocument>)
    | null;
  /** With no `document`: it is there already. Its pages lie as they do, and a
   *  PDF of it is all of it. */
  readonly isMade?: boolean;
  /** The paper the program made its pages for. */
  readonly paper?: string;
  readonly title?: string;
  readonly parent?: Window | null;
  /** Takes the dialog away, unanswered. */
  readonly signal?: AbortSignal;
}

/** The printers of `host`, followed until `stop`. */
export function followPrinters(host: Pick<PrintingHost, "read" | "subscribe">): {
  readonly printers: ReadSignal<readonly Printer[] | null>;
  readonly stop: () => void;
} {
  const known = () => host.read()?.printers ?? null;
  const printers = signal(known());
  const stop = host.subscribe(() => {
    printers.set(known());
  });
  return { printers, stop };
}

const PDF = " pdf";
const ADD = " add";
const VIEW = { width: 210, height: 272 };
const PDF_PAPERS = papersOf(COMMON_PAPERS);

/** Asks how to print; null when the user calls it off. */
export async function askHowToPrint(options: PrintDialogOptions): Promise<PrintChoice | null> {
  const { host, document: layOut, isMade = false } = options;
  const printers = computed(() => options.printers.get() ?? []);
  const isAsking = computed(() => options.printers.get() === null);
  const picked = signal(PDF);
  const printer = computed(() => printers.get().find((each) => each.id === picked.get()) ?? null);
  const copies = signal(1);
  /** Empty: all of them. */
  const ranges = signal("");
  // Every program says a paper, most of them only the country's.
  const programPaper = options.paper === host.regionPaper ? null : options.paper;
  /** What was chosen the last time with this printer, then what is now. */
  const last = computed(() => host.lastChoice(picked.get() === PDF ? null : picked.get()));
  const wantedPaper = signal<string | null>(null);
  const papers = computed(() => printer.get()?.papers ?? PDF_PAPERS);
  const paper = computed(() =>
    startPaper(
      papers.get(),
      wantedPaper.get(),
      programPaper,
      last.get().paper,
      printer.get()?.loaded,
      host.regionPaper,
    ),
  );
  const orientation = signal<PrintChoice["orientation"]>(options.orientation ?? "portrait");
  const wantedSides = signal<PrintChoice["twoSided"] | null>(null);
  const twoSided = computed(() => wantedSides.get() ?? last.get().twoSided ?? "off");
  const wantedColor = signal<boolean | null>(null);
  const color = computed(() => wantedColor.get() ?? last.get().color ?? true);

  /** Another printer has choices of its own. */
  const choose = (id: string) => {
    wantedPaper.set(null);
    wantedSides.set(null);
    wantedColor.set(null);
    picked.set(id);
  };

  // The document, laid out again for another paper.
  const pages = signal<PrintedDocument | null>(null);
  const failed = signal<string | null>(null);
  const at = signal(0);
  const body = new Box().flexRow().items("stretch").gap(16);
  // The user's printer, once it is known; from then on only they change it.
  let isPicked = false;
  /** Those there were when the user went to add one. */
  let before: ReadonlySet<string> | null = null;
  body.own(
    effect(() => {
      const added = before && printers.get().find(({ id }) => !before?.has(id));
      if (added) {
        before = null;
        choose(added.id);
      }
      if (isPicked || isAsking.get()) return;
      isPicked = true;
      const first = printers.get().find((each) => each.isDefault) ?? printers.get()[0];
      if (first) picked.set(first.id);
    }),
  );
  let turn = 0;
  body.own(
    effect(() => {
      // Its paper is the printer's.
      if (isAsking.get()) return;
      const wanted = { paper: paper.get(), orientation: orientation.get() };
      const mine = ++turn;
      layOut?.(wanted).then(
        (document) => {
          if (mine !== turn) return;
          at.set(Math.min(at.get(), document.count - 1));
          failed.set(null);
          pages.set(document);
        },
        (error: unknown) => {
          if (mine !== turn) return;
          pages.set(null);
          failed.set(error instanceof Error ? error.message : String(error));
        },
      );
    }),
  );
  const count = computed(() => pages.get()?.count ?? null);
  const chosen = computed(() =>
    ranges.get().trim() ? parsePages(ranges.get(), count.get() ?? Number.MAX_SAFE_INTEGER) : null,
  );

  const isLeftOut = (index: number) =>
    chosen.get()?.every(({ first, last }) => index + 1 < first || index + 1 > last) ?? false;

  const desk = new Box()
    .w(VIEW.width + 26)
    .h(VIEW.height + 26)
    .flexCol()
    .items("center")
    .justify("center")
    .background(fg(0.12))
    .border(fg(0.25));
  body.own(
    effect(() => {
      const document = pages.get();
      const index = at.get();
      if (!document) {
        const why = failed.get();
        desk.replaceChildren([
          new Text(why ?? "Preparing the pages…")
            .size(14)
            .foreground(why === null ? fg(0.65) : danger())
            .textAlign("center")
            .maxW(VIEW.width),
        ]);
        return;
      }
      const width = Math.round(Math.min(VIEW.width, VIEW.height * document.shape));
      desk.replaceChildren([
        new Box()
          .w(width)
          .h(Math.round(width / document.shape))
          .background(Color.hex("#ffffff"))
          .shadow(Color.hex("#000000").withOpacity(0.3), 3, 3, 0)
          .opacity(isLeftOut(index) ? 0.35 : 1)
          .child(document.picture(index, width)),
      ]);
    }),
  );
  const step = (by: number, icon: "px-chevron-left" | "px-chevron-right", label: string) =>
    new Button()
      .look("tool")
      .child(new Icon(icon))
      .tooltip(label)
      .ariaLabel(label)
      .bindEnabled(
        computed(() => {
          const to = at.get() + by;
          return to >= 0 && to < (count.get() ?? 0);
        }),
      )
      .onClick(() => {
        at.set(at.get() + by);
      });
  const preview = new Box()
    .flexCol()
    .items("center")
    .gap(6)
    .flexNone()
    .child(desk)
    .child(
      new Box()
        .flexRow()
        .items("center")
        .gap(8)
        .child(step(-1, "px-chevron-left", "Previous page"))
        .child(
          new Text()
            .size(14)
            .role("status")
            .bindText(
              computed(() =>
                count.get() === null
                  ? " "
                  : `Page ${String(at.get() + 1)} of ${String(count.get())}`,
              ),
            ),
        )
        .child(step(1, "px-chevron-right", "Next page")),
    );

  const row = (label: string, ...controls: Widget[]) =>
    new FormRow(label, controls, { labelWidth: 84, gap: 10, labelAlign: "left" });
  const which = new Select()
    .grow()
    .minW(0)
    .ariaLabel("Printer")
    .bindEntries(
      computed(() => [
        ...printers.get().map((each) => ({ value: each.id, label: each.label })),
        { value: PDF, label: "Save as PDF…" },
        { value: ADD, label: "Add or change printers…" },
      ]),
    )
    .bindValue(picked)
    .onChange((id) => {
      isPicked = true;
      if (id === ADD) {
        which.value(picked.get());
        before = new Set(printers.get().map((each) => each.id));
        void dispatchUrl("chooser:printer");
        return;
      }
      before = null;
      choose(id);
    });
  const says = computed(() => {
    if (isAsking.get()) return "Asking for the printers…";
    if (picked.get() === PDF) return "A file, with the text kept as text.";
    return printer.get()?.state === "printing" ? "It prints something else first." : "Ready.";
  });
  const trouble = computed(() => {
    if (picked.get() === PDF) return null;
    const now = printer.get();
    return now ? now.trouble : "It is no longer there.";
  });
  const typed = new Input()
    .grow()
    .minW(0)
    .placeholder("All, or some: 1-3, 5")
    .ariaLabel("Pages")
    .onInput((text) => {
      ranges.set(text);
      // The page shown is one that is printed.
      const [first] = chosen.get() ?? [];
      if (first && isLeftOut(at.get())) at.set(first.first - 1);
    });
  /** A PDF of a document that is there has its pages as they are. */
  const isAsked = computed(() => !isMade || picked.get() !== PDF);
  const form = new Box()
    .flexCol()
    .gap(9)
    .w(330)
    .child(row("Printer", which))
    .child(
      new Text()
        .size(14)
        .mL(94)
        .mT(-4)
        .role("status")
        .bindText(computed(() => trouble.get() ?? says.get()))
        .bindForeground(computed(() => (trouble.get() === null ? fg(0.65) : danger()))),
    )
    .child(
      row(
        "Copies",
        new Input()
          .type("number")
          .w(64)
          .flexNone()
          .ariaLabel("Copies")
          .value(String(copies.get()))
          .onInput((text) => {
            copies.set(Math.min(99, Math.max(1, Math.trunc(Number(text)) || 1)));
          }),
      ).bindVisible(computed(() => picked.get() !== PDF)),
    )
    .child(row("Pages", typed).bindVisible(isAsked))
    .child(
      row(
        "Paper",
        new Select()
          .grow()
          .minW(0)
          .ariaLabel("Paper")
          .bindEntries(
            computed(() => papers.get().map((each) => ({ value: each.id, label: each.label }))),
          )
          .bindValue(paper)
          .onChange((id) => {
            wantedPaper.set(id);
          }),
      ).bindVisible(isAsked),
    )
    .child(
      row(
        "Orientation",
        new Select()
          .grow()
          .minW(0)
          .ariaLabel("Orientation")
          .entries([
            { value: "portrait", label: "Portrait" },
            { value: "landscape", label: "Landscape" },
          ])
          .bindValue(orientation)
          .onChange((value) => {
            orientation.set(value === "landscape" ? "landscape" : "portrait");
          }),
      ).bindVisible(computed(() => !isMade)),
    )
    .child(
      row(
        "Two-sided",
        new Select()
          .grow()
          .minW(0)
          .ariaLabel("Two-sided")
          .entries([
            { value: "off", label: "No" },
            { value: "long-edge", label: "Long edge" },
            { value: "short-edge", label: "Short edge" },
          ])
          .bindValue(twoSided)
          .onChange((value) => {
            wantedSides.set(value === "long-edge" || value === "short-edge" ? value : "off");
          }),
      ).bindVisible(computed(() => printer.get()?.printsBothSides === true)),
    )
    .child(
      new Checkbox("In color")
        .mL(94)
        .bindChecked(color)
        .onChange((on) => {
          wantedColor.set(on);
        })
        .bindVisible(computed(() => printer.get()?.printsColor === true)),
    );
  if (layOut) body.child(preview);
  body.child(form);

  const dialog = customDialog({
    title: options.title ?? "Print",
    body,
    okLabel: "Print",
    initialFocus: which,
    ...(options.parent ? { parent: options.parent } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  body.own(
    effect(() => {
      // One that wants paper prints what waits once it has some.
      const isThere = picked.get() === PDF || (printer.get()?.state ?? "away") !== "away";
      dialog.setPrimaryEnabled(
        !isAsking.get() &&
          isThere &&
          (!isAsked.get() || !ranges.get().trim() || chosen.get() !== null) &&
          (!layOut || pages.get() !== null),
      );
    }),
  );
  if ((await dialog.result()) !== true) return null;
  const now = printer.get();
  return {
    printer: now?.id ?? null,
    copies: now ? copies.get() : 1,
    pages: isAsked.get() ? chosen.get() : null,
    paper: paper.get(),
    orientation: orientation.get(),
    twoSided: now?.printsBothSides ? twoSided.get() : "off",
    color: !now || (now.printsColor && color.get()),
  };
}
