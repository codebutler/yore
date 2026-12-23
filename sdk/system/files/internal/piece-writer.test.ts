import { expect, test } from "bun:test";
import type { FileWriter, LiveWriterRegistry } from "./open-write.ts";
import { PIECE_BYTES, pour, writeThrough, writeWhole, type PieceWriter } from "./piece-writer.ts";

/** A computer with one file, and what happened there. */
function far(there: string | null = null, limits: { room?: number; cuts?: boolean } = {}) {
  const { room = Infinity, cuts = true } = limits;
  const done: string[] = [];
  const state = { file: there };
  const open = (append: boolean): Promise<PieceWriter> => {
    done.push(append ? "go on" : "begin");
    let text = append ? (state.file ?? "") : "";
    return Promise.resolve({
      get size() {
        return text.length;
      },
      write(bytes: Uint8Array<ArrayBuffer>) {
        done.push(`write ${String(bytes.length)}`);
        if (text.length + bytes.length > room)
          return Promise.reject(Object.assign(new Error("full"), { code: "ENOSPC" }));
        text += new TextDecoder().decode(bytes);
        return Promise.resolve();
      },
      ...(cuts
        ? {
            truncate(size: number) {
              text = text.slice(0, size);
              return Promise.resolve();
            },
          }
        : {}),
      finish() {
        done.push("finish");
        state.file = text;
        return Promise.resolve({ size: text.length });
      },
      drop() {
        done.push("drop");
        return Promise.resolve();
      },
    });
  };
  const registry: LiveWriterRegistry = new Map();
  const sizes: unknown[] = [];
  const through = (
    from: number | null,
    opener: (append: boolean) => Promise<PieceWriter | null> = open,
  ) =>
    writeThrough("/f", {
      from,
      open: opener,
      registry,
      changed: (record) => sizes.push((record as { size: number }).size),
    });
  return {
    done,
    state,
    registry,
    sizes,
    open,
    through,
    writer: async (from: number | null): Promise<FileWriter> => {
      const file = await through(from);
      if (!file) throw new Error("no writer");
      return file;
    },
  };
}
const bytes = (text: string) => new TextEncoder().encode(text);
const code = (work: Promise<unknown>) =>
  work.then(
    () => "",
    (error: unknown) => (error as { code?: string }).code ?? (error as Error).name,
  );

test("every piece goes there as it is written, in order", async () => {
  const { done, state, registry, sizes, writer } = far("old");
  const file = await writer(null);
  await Promise.all([file.write(bytes("one ")), file.write(new Blob(["two "]))]);
  expect(file.size).toBe(8);
  expect(registry.get("/f")).toBe(file);
  expect(state.file).toBe("old");
  await file.close();
  expect(state.file).toBe("one two ");
  expect(done).toEqual(["begin", "write 4", "write 4", "finish"]);
  expect(sizes).toEqual([8]);
  expect(registry.size).toBe(0);
  await file.close();
  expect(done).toHaveLength(4);
  expect(await code(file.write(bytes("x")))).toBe("EBADF");
});

test("one that goes on is opened there only when something is written", async () => {
  const { done, state, writer } = far("old");
  const read = await writer(3);
  expect(read.size).toBe(3);
  await read.close();
  expect(done).toEqual([]);
  const file = await writer(3);
  await file.write(bytes("er"));
  await file.close();
  expect(state.file).toBe("older");
});

test("an error comes at the write, and the file is given up", async () => {
  const { done, state, registry, writer } = far("old", { room: 5 });
  const file = await writer(null);
  await file.write(bytes("1234"));
  expect(await code(file.write(bytes("5678")))).toBe("ENOSPC");
  expect(await code(file.write(bytes("5")))).toBe("ENOSPC");
  expect(await code(file.close())).toBe("ENOSPC");
  // Asked again, it does not say that all is well.
  expect(await code(file.close())).toBe("ENOSPC");
  expect(state.file).toBe("old");
  expect(done).toEqual(["begin", "write 4", "write 4", "drop"]);
  expect(registry.size).toBe(0);
});

test("cut: to nothing it begins anew; elsewhere only where that computer can", async () => {
  const { state, writer } = far("a long story");
  const anew = await writer(12);
  await anew.truncate(0);
  await anew.write(bytes("new"));
  await anew.close();
  expect(state.file).toBe("new");
  const cut = await writer(3);
  expect(await code(cut.truncate(4))).toBe("RangeError");
  await cut.truncate(2);
  await cut.close();
  expect(state.file).toBe("ne");
  const grows = await far("abc", { cuts: false }).writer(3);
  expect(await code(grows.truncate(2))).toBe("ENOTSUP");
});

test("abort leaves what was there; no writer there means none here", async () => {
  const { state, done, writer, through } = far("old");
  const file = await writer(null);
  await file.write(bytes("new"));
  await file.abort();
  expect(state.file).toBe("old");
  expect(done.at(-1)).toBe("drop");
  const none = () => Promise.resolve(null);
  expect(await through(null, none)).toBeNull();
  const late = await through(3, none);
  expect(late && (await code(late.write(bytes("x"))))).toBe("ENOTSUP");
});

test("a file is poured in pieces, and one that ends early is an error", async () => {
  const lengths: number[] = [];
  await pour(new Blob([new Uint8Array(PIECE_BYTES + 5)]), (piece) => {
    lengths.push(piece.length);
    return Promise.resolve();
  });
  expect(lengths).toEqual([PIECE_BYTES, 5]);
  let closed = 0;
  const short = {
    size: 10,
    read: (at: number) => Promise.resolve(new Uint8Array(at === 0 ? 6 : 0)),
    close: () => {
      closed++;
      return Promise.resolve();
    },
  };
  const { state, done, open } = far("old");
  expect(await code(writeWhole(await open(false), short))).toBe("EIO");
  expect(closed).toBe(1);
  expect(done).toEqual(["begin", "write 6", "drop"]);
  expect(state.file).toBe("old");
});
