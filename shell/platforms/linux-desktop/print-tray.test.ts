import { afterAll, beforeAll, expect, test } from "bun:test";
import type { PrintJob } from "../../../sdk/platform/printing.ts";
import { standingOf } from "../linux-programs/printing/view.ts";
import { installAppRuntimeFixture } from "../../../sdk/system/apps/internal/app-service-test-fixture.ts";
import { iconById } from "../../../sdk/system/tray/internal/model.ts";
import { printingLabel, showPrinting } from "./print-tray.ts";

installAppRuntimeFixture(beforeAll, afterAll);

const job = (more: Partial<PrintJob> = {}): PrintJob => ({
  id: 1,
  title: "Garden Book",
  printer: "Study",
  state: "printing",
  pages: 0,
  trouble: null,
  ...more,
});

test("the tray says what prints, and first what is stuck", () => {
  expect(printingLabel([job()])).toBe("Printing “Garden Book”");
  expect(printingLabel([job(), job()])).toBe("Printing 2 documents");
  expect(printingLabel([job(), job({ state: "stuck", trouble: "It is out of paper." })])).toBe(
    "Study: It is out of paper.",
  );
});

test("the queue says how far a job is", () => {
  expect(
    [{}, { pages: 1 }, { pages: 2 }, { state: "waiting" } as const].map((each) =>
      standingOf(job(each)),
    ),
  ).toEqual(["Printing", "Printing, 1 page printed", "Printing, 2 pages printed", "Waiting"]);
});

test("the icon is there for what already prints, and goes with the last", () => {
  let jobs = [job()];
  let tell = () => {};
  const ended = new AbortController();
  showPrinting(
    ended.signal,
    {
      read: () => ({ printers: [], found: [], jobs, why: null, isOff: false }),
      subscribe(listener) {
        tell = listener;
        return () => {};
      },
    },
    () => {},
  );
  const label = () => iconById("system-printing")?.spec.get().label;
  try {
    expect(label()).toBe("Printing “Garden Book”");
    jobs = [];
    tell();
    expect(label()).toBeUndefined();
  } finally {
    ended.abort();
  }
});
