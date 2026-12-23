import { expect, test } from "bun:test";
import { YoreError } from "../../../sdk/std/errors.ts";
import { keepLink, keepOpen, type RemoteFile } from "./link.ts";

interface Line {
  readonly nth: number;
  isOver: boolean;
}
function setUp() {
  let nth = 0;
  const lines: Line[] = [];
  const isOver = (line: Line) => line.isOver;
  const link = keepLink<Line>({
    connect() {
      const line = { nth: ++nth, isOver: false };
      lines.push(line);
      return Promise.resolve(line);
    },
    isOver,
    end: () => Promise.resolve(),
    meaning: (error) => error,
  });
  const breakIt = (line: Line) => {
    line.isOver = true;
    return Promise.reject(new YoreError("lost", "ENOTCONN"));
  };
  return { link, lines, isOver, breakIt };
}

test("a question that may be asked twice goes on over a new connection", async () => {
  const { link, lines, breakIt } = setUp();
  const once = (line: Line) => (line.nth === 1 ? breakIt(line) : Promise.resolve(line.nth));
  expect(await link.ask(once, true)).toBe(2);
  expect(lines).toHaveLength(2);
});

test("one that may not is refused, and the next one connects anew", async () => {
  const { link, breakIt } = setUp();
  await expect(link.ask(breakIt)).rejects.toThrow("lost");
  expect(await link.ask((line) => Promise.resolve(line.nth))).toBe(2);
});

test("all who ask at once share one connection; after its end there is none", async () => {
  const { link, lines } = setUp();
  await Promise.all([1, 2, 3].map(() => link.ask(() => Promise.resolve())));
  expect(lines).toHaveLength(1);
  await link.close();
  await expect(link.get()).rejects.toMatchObject({ code: "ENOTCONN" });
});

test("a file that is read is opened anew, unless it is another; one that is written is lost", async () => {
  const { link, lines, isOver } = setUp();
  let size = 5;
  const open = (): Promise<RemoteFile> =>
    Promise.resolve({
      size,
      modifiedAt: 1,
      read: () => Promise.resolve(new Uint8Array(1)),
      write: () => Promise.resolve(),
      resize: () => Promise.resolve(),
      setModified: () => Promise.resolve(),
      flush: () => Promise.resolve(),
      close: () => Promise.resolve(),
    });
  const at = (write: boolean) =>
    keepOpen(
      link,
      isOver,
      (error) => error,
      { path: "/x", isGone: false },
      { read: true, write },
      open,
    );
  const signal = new AbortController().signal;
  const drop = () => {
    for (const line of lines) line.isOver = true;
  };
  const read = await at(false);
  const written = await at(true);
  drop();
  expect(await read.read(0, 1, signal)).toHaveLength(1);
  await expect(written.write(0, new Uint8Array(1), signal)).rejects.toMatchObject({ code: "EIO" });
  await expect(written.close(signal)).rejects.toMatchObject({ code: "EIO" });
  drop();
  size = 6;
  await expect(read.read(0, 1, signal)).rejects.toMatchObject({ code: "ESTALE" });
});
