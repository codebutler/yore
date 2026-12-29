import { expect, test } from "bun:test";
import { factsOf, jobOf, queueName, queueOf, troubleOf } from "./facts.ts";
import { decodeAnswer, encodeRequest, OPERATION, textOf, type IppAttribute } from "./ipp.ts";
import { parseKept } from "./kept.ts";
import { defaultOf, withDefault } from "./lpoptions.ts";

/** What ippeveprinter, CUPS's made-up printer, answered. */
const ANSWER = [
  "AgAAAAAAAAEBRwASYXR0cmlidXRlcy1jaGFyc2V0AAV1dGYtOEgAG2F0dHJpYnV0ZXMtbmF0dXJhbC1sYW5ndWFnZQ",
  "ACZW4ERAANbWVkaWEtZGVmYXVsdAASbmFfbGV0dGVyXzguNXgxMWluRAALbWVkaWEtcmVhZHkAEm5hX2xldHRlcl84",
  "LjV4MTFpbkQAAAASbmFfaW5kZXgtNHg2XzR4NmluRAAPbWVkaWEtc3VwcG9ydGVkABJuYV9sZXR0ZXJfOC41eDExaW",
  "5EAAAAEW5hX2xlZ2FsXzguNXgxNGluRAAAABBpc29fYTRfMjEweDI5N21tRAAAABhuYV9udW1iZXItMTBfNC4xMjV4",
  "OS41aW5EAAAAEGlzb19kbF8xMTB4MjIwbW1EAAAAEm5hX2luZGV4LTN4NV8zeDVpbkQAAAASb2VfcGhvdG8tbF8zLj",
  "V4NWluRAAAABJuYV9pbmRleC00eDZfNHg2aW5EAAAAEGlzb19hNl8xMDV4MTQ4bW1EAAAADG5hXzV4N181eDdpbkQA",
  "AAAQaXNvX2E1XzE0OHgyMTBtbUQAGnByaW50LWNvbG9yLW1vZGUtc3VwcG9ydGVkAARhdXRvRAAAAAVjb2xvckQAAA",
  "AKbW9ub2Nocm9tZUEAFnByaW50ZXItbWFrZS1hbmQtbW9kZWwAD0V4YW1wbGUgTGFzZXIgOUQAD3NpZGVzLXN1cHBv",
  "cnRlZAAJb25lLXNpZGVkRAAAABN0d28tc2lkZWQtbG9uZy1lZGdlRAAAABR0d28tc2lkZWQtc2hvcnQtZWRnZUEADH",
  "ByaW50ZXItaW5mbwAFU3R1ZHlBABBwcmludGVyLWxvY2F0aW9uAAxTZWNvbmQgZmxvb3IjAA1wcmludGVyLXN0YXRl",
  "AAQAAAADRAAVcHJpbnRlci1zdGF0ZS1yZWFzb25zAARub25lAw==",
].join("");
const said = (...printer: IppAttribute[]) =>
  decodeAnswer(encodeRequest({ operation: 0, about: [], printer })).printers[0] ?? new Map();

test("a real answer is read", () => {
  const { status, printers } = decodeAnswer(new Uint8Array(Buffer.from(ANSWER, "base64")));
  expect(status).toBe(0);
  const facts = factsOf(printers[0] ?? new Map(), "x");
  expect({ ...facts, papers: facts.papers.length }).toEqual({
    label: "Study",
    model: "Example Laser 9",
    place: "Second floor",
    state: "ready",
    trouble: null,
    papers: 11,
    loaded: "na_letter_8.5x11in",
    printsColor: true,
    printsBothSides: true,
  });
});

test("a request says each value in its own type", () => {
  const whole = encodeRequest({
    operation: OPERATION.printJob,
    about: [["name", "job-name", `${"ü".repeat(127)}€`]],
    job: [
      ["integer", "copies", 2],
      ["boolean", "good", true],
      ["range", "page-ranges", [1, 3], [5, 5]],
    ],
    document: Uint8Array.of(37, 80),
  });
  const read = decodeAnswer(whole);
  // A name holds 255 bytes, and no half of a letter.
  expect(textOf(read.operation, "job-name")).toBe("ü".repeat(127));
  expect([...(read.jobs[0] ?? [])]).toEqual([
    ["copies", [2]],
    ["good", [true]],
    [
      "page-ranges",
      [
        [1, 3],
        [5, 5],
      ],
    ],
  ]);
  expect(Array.from(whole.subarray(-3))).toEqual([3, 37, 80]);
  expect(() => decodeAnswer(whole.subarray(0, 40))).toThrow("cut off");
});

test("what is in a collection is no attribute of the printer's", () => {
  const text = (value: string) => [0, value.length, ...Buffer.from(value)];
  const bytes = [2, 0, 0, 0, 0, 0, 0, 1, 4];
  bytes.push(0x34, ...text("media-col"), 0, 0, 0x4a, 0, 0, ...text("size"));
  bytes.push(
    0x34,
    0,
    0,
    0,
    0,
    0x4a,
    0,
    0,
    ...text("x"),
    0x21,
    0,
    0,
    0,
    4,
    0,
    0,
    0,
    9,
    0x37,
    0,
    0,
    0,
    0,
  );
  bytes.push(0x37, 0, 0, 0, 0, 0x42, ...text("printer-info"), ...text("Study"), 3);
  const [printer] = decodeAnswer(Uint8Array.from(bytes)).printers;
  expect([...(printer ?? [])]).toEqual([
    ["media-col", []],
    ["printer-info", ["Study"]],
  ]);
});

test("a printer's trouble is what keeps it from printing", () => {
  const trouble = (state: number, ...reasons: string[]) =>
    troubleOf(
      said(["enum", "printer-state", state], ["keyword", "printer-state-reasons", ...reasons]),
    );
  expect(trouble(4, "cups-waiting-for-job-completed", "media-empty-warning")).toBe(
    "It is out of paper.",
  );
  expect(trouble(4, "media-needed-warning", "media-jam-error")).toBe("Paper is stuck in it.");
  // A second tray that is empty, and ink that will do for a while.
  expect(trouble(3, "media-empty-report", "marker-supply-low-warning")).toBeNull();
  expect(trouble(3, "media-needed-report")).toBe("It is out of paper.");
  expect(trouble(5, "paused")).toBe("It is paused.");
  expect(trouble(5, "none")).toBe("It has stopped.");
});

test("a job is stuck by its printer, or by itself", () => {
  const job = (state: number, trouble: string | null) =>
    jobOf(
      said(
        ["integer", "job-id", 7],
        ["enum", "job-state", state],
        ["text", "job-printer-state-message", "A filter failed."],
      ),
      { label: "Study", trouble },
    );
  expect(job(3, null)?.state).toBe("waiting");
  expect(job(5, null)).toMatchObject({ title: "Untitled", printer: "Study", state: "printing" });
  expect(job(5, "Its cover is open.")).toMatchObject({
    state: "stuck",
    trouble: "Its cover is open.",
  });
  expect(job(6, null)?.trouble).toBe("It was not printed. A filter failed.");
  expect(job(9, null)).toBeNull();
});

test("a queue has the name CUPS would give it", () => {
  expect(["Study", "HP LaserJet 9 (2nd floor)", "_x_"].map(queueName)).toEqual([
    "Study",
    "HP_LaserJet_9_2nd_floor",
    "_x",
  ]);
  expect(queueName("プリンター")).toMatch(/^Printer_\w+$/);
  expect(queueOf("ipp://localhost:631/printers/HP%20x")).toBe("HP x");
});

test("the default is changed among other printers' options", () => {
  const before = "Dest Office sides=one-sided\nDefault Study media=A4\n# kept\n";
  expect(defaultOf(before)).toBe("Study");
  const after = withDefault(before, "Office");
  expect(after).toBe("Default Office sides=one-sided\nDest Study media=A4\n# kept\n");
  expect(withDefault("Default Study\n", "Den")).toBe("Default Den\n");
  expect(withDefault("Default Study\n", null)).toBe("");
  expect(defaultOf("Dest Study\n")).toBeNull();
});

test("what is kept and makes no sense is left out", () => {
  expect(
    parseKept('{"printers":[{"id":"x"},3],"choices":{"x":{"paper":4,"color":false},"y":1}}'),
  ).toEqual({ printers: [], choices: { x: { color: false }, y: {} } });
  expect(parseKept("[]").printers).toEqual([]);
});
