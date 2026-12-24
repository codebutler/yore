import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { DrawingOverrun } from "../../../sdk/platform/thumbnails.ts";
import type { openBareSandbox } from "../../../sdk/platform/native/linux/programs/bubblewrap.ts";
import { bindFileSystem } from "../../../sdk/system/files/internal/files-binding.ts";
import { createPictureMaker } from "./picture-maker.ts";

const releases: (() => void)[] = [];
afterEach(() => {
  for (const release of releases.splice(0).reverse()) release();
  mock.restore();
});

/** Another program in the place of `yore-netd draw`, with no sandbox: what it
 *  does with what it was given. */
function maker(program: string, now?: () => number, isShort = () => false) {
  const files: Record<string, Uint8Array<ArrayBuffer>> = {
    "/cat": Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0),
    "/film": new TextEncoder().encode("\0\0\0\x20ftypisom"),
    "/words": new TextEncoder().encode("Milk\n"),
  };
  releases.push(
    bindFileSystem({
      readBlob: (path: string) => Promise.resolve(new Blob([files[path] ?? new Uint8Array()])),
    } as unknown as Parameters<typeof bindFileSystem>[0]),
  );
  let started = 0;
  const open: typeof openBareSandbox = (command) => {
    started++;
    return { command, files: [], close() {} };
  };
  const pictures = createPictureMaker([process.execPath, "-e", program], open, now, isShort);
  releases.push(() => {
    pictures.dispose();
  });
  return {
    source: () => pictures.source(),
    started: () => started,
    make(path: string) {
      const make = pictures.source();
      if (typeof make === "string") throw new Error(make);
      return make({ path, type: "file" }, 32);
    },
  };
}

const failure = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error: unknown) => error,
  );

const HEARS = `
  const say = (bytes) => new Promise((done) => process.stdout.write(Uint8Array.from(bytes), done));
  await say([1]);
  const parts = [];
  for await (const part of process.stdin) parts.push(part);
  const [line, ...rest] = Buffer.concat(parts).toString("latin1").split("\\n");
  const { kind, page, px } = JSON.parse(line);
  await say([2]);
`;

test("each file is drawn by a process of its own, which is given its bytes", async () => {
  const pictures = maker(
    `${HEARS} await say([0xff, 0xd8, 0xff, ...Buffer.from([kind, page, px, rest.join("|").length].join())]);`,
  );
  const said = async (path: string) => {
    const picture = await pictures.make(path);
    return picture && new TextDecoder().decode(picture.subarray(3));
  };
  expect(await said("/cat")).toBe("image,false,32,5");
  expect(await said("/words")).toBe("text,false,32,5");
  // Two, and the one that waits for the next.
  expect(pictures.started()).toBe(3);
  // A film is not even given to one.
  expect(await said("/film")).toBeNull();
  expect(pictures.started()).toBe(3);
});

test("a file with no picture has none, and one that breaks its process costs only itself", async () => {
  const pictures = maker(`${HEARS} if (kind === "image") process.kill(process.pid, "SIGSEGV");`);
  expect(await pictures.make("/words")).toBeNull();
  // It would again.
  expect(await failure(pictures.make("/cat"))).toBeInstanceOf(DrawingOverrun);
  expect(await pictures.make("/words")).toBeNull();
  expect(pictures.source()).not.toBe("none");
});

test("a file is not blamed where something else has the memory", async () => {
  const ends = `${HEARS} process.kill(process.pid, "SIGKILL");`;
  const other = await failure(maker(ends, undefined, () => true).make("/cat"));
  expect(String(other)).toContain("too little memory");
  expect(other).not.toBeInstanceOf(DrawingOverrun);
  releases.shift()?.();
  // It was the drawing's own: it comes back with its end.
  let looks = 0;
  const own = await failure(maker(ends, undefined, () => ++looks < 3).make("/cat"));
  expect(own).toBeInstanceOf(DrawingOverrun);
});

test("one that says more than a picture, or something else, is not heard out", async () => {
  const much = await failure(
    maker(`${HEARS} for (;;) await say(Buffer.alloc(65536));`).make("/cat"),
  );
  expect(much).toBeInstanceOf(DrawingOverrun);
  expect(String(much)).toContain("too much");
  releases.shift()?.();
  const other = await failure(maker(`${HEARS} await say(Buffer.from("<svg>"));`).make("/cat"));
  expect(other).toBeInstanceOf(DrawingOverrun);
});

test("where no such process can be started, neighbors hear that nobody draws, for a while", async () => {
  spyOn(console, "warn").mockImplementation(() => {});
  let now = 0;
  const pictures = maker('console.error("no namespaces"); process.exit(1)', () => now);
  const why = await failure(pictures.make("/cat"));
  expect(String(why)).toContain("no namespaces");
  expect(why).not.toBeInstanceOf(DrawingOverrun);
  expect(pictures.source()).toBe("none");
  now = 6 * 60_000;
  expect(pictures.source()).not.toBe("none");
});
