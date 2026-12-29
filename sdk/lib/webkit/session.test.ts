import { expect, test } from "bun:test";
import { failurePage } from "./failure-page.ts";
import type { Canvas } from "../../gui/toolkit.ts";
import type { DialogWorkerTransport } from "../../system/dialog/internal/transport.ts";
import { setDialogWorkerTransport } from "../../system/dialog/internal/transport.ts";
import { answerQuestion, createPatience, savedName } from "./questions.ts";
import { locationChanges, outsideAddress } from "./session.ts";

test("a page's addresses: sent there, a link, one put in its place, and back", () => {
  const changes = locationChanges();
  expect(changes.classify("https://a.test/", 0)).toBe("seed");
  expect(changes.classify("https://a.test/", 0)).toBe("same");
  expect(changes.classify("https://a.test/next", 1)).toBe("navigate");
  expect(changes.classify("https://a.test/next?q", 1)).toBe("redirect");
  expect(changes.classify("https://a.test/", 0)).toBe("navigate");
  changes.sent();
  expect(changes.classify("https://b.test/", 1)).toBe("redirect");
});

test("what a server names a download is a name in the folder, never a path", () => {
  expect(savedName("report.pdf")).toBe("report.pdf");
  expect(savedName("../../.bashrc")).toBe("bashrc");
  expect(savedName("report\u202Efdp.exe")).toBe("reportfdp.exe");
  expect(savedName("C:\\files\\a.txt")).toBe("a.txt");
  expect(savedName("a\u0000b\n.txt")).toBe("ab.txt");
  expect(savedName("..")).toBe("download");
  expect(savedName("")).toBe("download");
});

test("a page that did not load names its address as text", () => {
  const page = failurePage("No <b>", "why & how", 'https://a.test/"><script>x()</script>');
  expect(page).not.toContain("<script>");
  expect(page).toContain("No &lt;b&gt;");
  expect(page).toContain("Reload");
});

test("what the user is asked to open is what opens", () => {
  expect(outsideAddress("mailto:a@b.test")).toEqual({
    scheme: "mailto",
    address: "mailto:a@b.test",
  });
  expect(outsideAddress("MAILTO:a@b.test")?.scheme).toBe("mailto");
  // dispatchUrl opens what is inside such a one.
  expect(outsideAddress("mailto:a@b.test#link=text%3Anote")).toBeNull();
  expect(outsideAddress("mailto:a@b.test#LINK=text%3Anote")).toBeNull();
  expect(outsideAddress("no address")).toBeNull();
});

test("a page that asks without end is stopped, and only that site", async () => {
  let time = 0;
  let goOn = true;
  const patience = createPatience(() => time);
  const asked: string[] = [];
  const offers: string[] = [];
  const ask = (address: string) =>
    patience.ask(
      address,
      () => {
        asked.push(address);
        return Promise.resolve("yes");
      },
      () => {
        offers.push(address);
        return Promise.resolve(goOn);
      },
    );
  const noisy = "https://noisy.test/a";
  for (let i = 0; i < 3; i++) expect(await ask(noisy)).toBe("yes");
  expect(offers).toEqual([]);
  expect(await ask(noisy)).toBe("yes");
  expect(offers).toEqual([noisy]);
  await ask(noisy);
  await ask(noisy);
  goOn = false;
  expect(await ask(noisy)).toBeNull();
  time += 60_000;
  // Another page of the site is the same site.
  expect(await ask("https://noisy.test/b")).toBeNull();
  expect(asked).toHaveLength(6);
  expect(await ask("https://quiet.test/")).toBe("yes");
  patience.reset();
  expect(await ask(noisy)).toBe("yes");
  // Questions far apart are never in a row.
  offers.length = 0;
  for (let i = 0; i < 9; i++) {
    time += 10_000;
    expect(await ask(noisy)).toBe("yes");
  }
  expect(offers).toEqual([]);
});

test("a permission is asked for by the site's name, and Enter and Escape mean no", async () => {
  const asked: { message: string; buttons: readonly string[] }[] = [];
  let answer = (_buttons: readonly string[]): string | null => null;
  const release = setDialogWorkerTransport({
    message: (message: string, { buttons = [] }: { buttons?: readonly string[] }) => {
      asked.push({ message, buttons });
      return Promise.resolve(answer(buttons));
    },
  } as unknown as DialogWorkerTransport);
  const ask = () =>
    answerQuestion(
      { type: "permission", what: "camera" },
      {
        canvas: {} as Canvas,
        owner: null,
        signal: new AbortController().signal,
        address: "https://meet.test/room",
      },
    );
  try {
    expect(await ask()).toEqual([false]);
    // The first button is Enter's.
    answer = (buttons) => buttons[0] ?? null;
    expect(await ask()).toEqual([false]);
    answer = (buttons) => buttons[1] ?? null;
    expect(await ask()).toEqual([true]);
    expect(asked[0]?.message).toBe("Allow meet.test to use your camera?");
  } finally {
    release();
  }
});
