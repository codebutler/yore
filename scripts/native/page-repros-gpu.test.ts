import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { GUI, SHIFT, TEXT_INPUT, startPageJourney } from "./page-journey.ts";

// The Page repros in docs/repros/ on the Skia renderer. The renderer-neutral
// ones run as written (open failures, persistence, owner retirement,
// checkpoints); the input journeys (navigation, typing, Cmd+Z) use the same
// modules for state and SDL events for input. The browser half is
// docs/repros/page-repros-browser.ts, whose results the expectations below
// copy.
const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

const allTrue = (result: Record<string, unknown>) => {
  for (const [name, value] of Object.entries(result))
    if (typeof value === "boolean") expect([name, value]).toEqual([name, true]);
};

gpu(
  "the Page repros run on the Skia renderer as they do in the browser",
  async () => {
    const j = await startPageJourney(
      required(library, "scripts/native/page-repros-gpu.test.ts:21"),
      "page-repros-gpu",
    );
    const { key, text, settle, focusWindow } = j;
    try {
      // Renderer-neutral: open failures, exact persistence, retirement and
      // the checkpoint ordering, run unchanged.
      allTrue(await (await import("../../docs/repros/page-failed-open.mjs")).probeFailedOpen());
      allTrue(await (await import("../../docs/repros/page-persistence.mjs")).probePersistence());
      allTrue(
        await (await import("../../docs/repros/page-owner-retirement.mjs")).probeOwnerRetirement(),
      );
      const checkpoint = await import("../../docs/repros/page-checkpoint.mjs");
      allTrue(await checkpoint.probePageCheckpoint());
      allTrue(await checkpoint.probePageExportCheckpoint());
      allTrue(await checkpoint.probePageLoadReceipt());
      // Sharing's seed cancellation and checkpoint ordering (no transport).
      // The file's third probe checks the DOM projection itself; the Skia
      // surface's remote receive is page-share-gpu.test.ts's.
      const share = await import("../../docs/repros/page-share-checkpoint.mjs");
      allTrue(await share.probePageShareSeedCancellation());
      allTrue(await share.probePageSharePublication());

      // Navigation: Shift+Down from offset 3 selects to the same place a
      // line down and changes neither the document nor its history.
      const navigation = await import("../../docs/repros/page-navigation.mjs");
      await navigation.prepare();
      focusWindow();
      await settle();
      key("ArrowDown", SHIFT);
      await settle();
      expect(await navigation.inspectModel()).toEqual({
        selection: { from: 3, to: 13, direction: "forward" },
        selected: "st linese",
        unchanged: true,
        noHistory: true,
      });

      // Typing at the caret Page opens with: saved, undone, redone, reopened.
      const production = await import("../../docs/repros/page-shared-production.mjs");
      const { id } = await production.prepare();
      focusWindow();
      await settle();
      text(TEXT_INPUT, "Typed ");
      await settle();
      allTrue(await production.finish(id));

      // #1482: Cmd+Z undoes exactly one step, through Page's history once.
      const threads = await import("../../docs/repros/page-review-threads.mjs");
      await threads.open("<p>one two three</p>");
      focusWindow();
      await threads.selectRange(3, 3);
      await settle();
      text(TEXT_INPUT, "X");
      await settle();
      expect((await threads.state()).html).toBe("<p>oneX two three</p>");
      threads.instrument();
      key("z", GUI);
      await settle();
      expect(await threads.state()).toEqual({
        html: "<p>one two three</p>",
        selection: { from: 3, to: 3, direction: "none" },
        undo: 0,
        redo: 1,
      });
      expect(threads.instrumented()).toEqual({ pageHistory: 1 });
    } finally {
      await j.dispose();
    }
  },
  180_000,
);
