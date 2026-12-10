import { expect, mock, test } from "bun:test";
import type {
  CompositorSeat,
  GreenfieldDataSource,
  GreenfieldPipeReader,
  GreenfieldPipeWriter,
} from "../../../../vendor/greenfield/greenfield.d.mts";
import { createCompositorClipboardHandler } from "./compositor.ts";
import type { GreenfieldCommand, GreenfieldEvent } from "./greenfield-protocol.ts";
import {
  createGreenfieldSelectionBridge,
  createPipes,
  HostSelectionDataSource,
  receiveGreenfieldMessage,
} from "./greenfield-session.ts";

const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
const VALID_PNG_B = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x09, 0x08]);
const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

function makeFakeSeat(): CompositorSeat & {
  setGuestSelection(source: GreenfieldDataSource | undefined): void;
  setCalls: Array<{ source: GreenfieldDataSource | undefined; serial: number }>;
} {
  const setCalls: Array<{ source: GreenfieldDataSource | undefined; serial: number }> = [];
  const seat: CompositorSeat & {
    setGuestSelection(source: GreenfieldDataSource | undefined): void;
    setCalls: Array<{ source: GreenfieldDataSource | undefined; serial: number }>;
  } = {
    selectionDataSource: undefined,
    selectionListeners: [],
    setCalls,
    setSelectionInternal(source, serial) {
      seat.selectionDataSource = source;
      setCalls.push({ source, serial });
      for (const listener of Array.from(seat.selectionListeners)) listener();
    },
    setGuestSelection(source) {
      seat.selectionDataSource = source;
      for (const listener of Array.from(seat.selectionListeners)) listener();
    },
  };
  return seat;
}

function makeGuestDataSource(
  payloads: Record<string, Uint8Array | (() => Promise<Uint8Array | null>)>,
  mimeTypes = Object.keys(payloads),
): GreenfieldDataSource {
  return {
    mimeTypes,
    inputOutput: {
      mkfifo(): Promise<[GreenfieldPipeReader, GreenfieldPipeWriter]> {
        const chunks: Blob[] = [];
        let finish!: () => void;
        const done = new Promise<void>((resolve) => {
          finish = resolve;
        });
        let closed = false;
        const end = () => {
          if (closed) return;
          closed = true;
          finish();
        };
        const read = async () => {
          await done;
          return new Blob(chunks);
        };
        return Promise.resolve([
          {
            read,
            readBlob: read,
            async readStream() {
              return (await read()).stream();
            },
            close() {
              end();
              return Promise.resolve();
            },
          },
          {
            write(blob: Blob) {
              chunks.push(blob);
              return Promise.resolve();
            },
            close() {
              end();
              return Promise.resolve();
            },
          },
        ]);
      },
    },
    accepted: false,
    compositorAction: 0,
    currentDndAction: 0,
    dndActions: 0,
    setSelection: true,
    version: 3,
    send(mimeType, ioFD) {
      const entry = payloads[mimeType];
      void (async () => {
        try {
          const bytes = typeof entry === "function" ? await entry() : entry;
          if (bytes) await ioFD.write(new Blob([new Uint8Array(bytes)], { type: mimeType }));
        } finally {
          await ioFD.close();
        }
      })();
    },
    accept() {},
    action() {},
    cancel() {},
    dndDropPerformed() {},
    notifyFinish() {},
    addDestroyListener() {},
    removeDestroyListener() {},
    destroyDataSource() {},
    onDestroy: () => Promise.resolve(),
  };
}

const message = { buffer: new Uint32Array([7, 8]), fds: [] };

test("guest messages and custom completion handlers retain their receivers and values", () => {
  const reason = { rejected: true };
  const seen: unknown[] = [];
  const completion = {
    catch(handler: (value: unknown) => unknown) {
      expect(this).toBe(completion);
      handler(reason);
      return "ignored completion value";
    },
  };
  const connection = {
    message(value: typeof message) {
      expect(this).toBe(connection);
      expect(value).toBe(message);
      return completion;
    },
  };
  receiveGreenfieldMessage(connection, message, (value) => seen.push(value));
  expect(seen).toEqual([reason]);
  expect(seen[0]).toBe(reason);
});

test("an asynchronous vendor rejection is observed without replacing its reason", async () => {
  const reason = new Error("invalid guest packet");
  const seen: unknown[] = [];
  receiveGreenfieldMessage({ message: () => Promise.reject(reason) }, message, (value) =>
    seen.push(value),
  );
  expect(seen).toEqual([]);
  await Promise.resolve();
  expect(seen).toEqual([reason]);
  expect(seen[0]).toBe(reason);
});

test("synchronous failures escape to the session's existing error boundary", () => {
  const reason = new Error("synchronous decoder failure");
  expect(() => {
    receiveGreenfieldMessage(
      {
        message: () => {
          throw reason;
        },
      },
      message,
      () => {},
    );
  }).toThrow(reason);
  receiveGreenfieldMessage({ message: () => undefined }, message, () => {
    throw new Error("unexpected rejection");
  });
  expect(() => {
    receiveGreenfieldMessage({ message: () => ({ catch: 42 }) }, message, () => {});
  }).toThrow(TypeError);
});

test("HostSelectionDataSource advertises image/HTML/text MIMEs, transfers exact bytes, and closes pipe on unknown MIME", async () => {
  const source = new HostSelectionDataSource({
    text: "hello",
    html: "<b>hello</b>",
    mimes: { "image/png": VALID_PNG, "image/jpeg": VALID_JPEG },
  });
  expect(source.mimeTypes).toContain("image/png");
  expect(source.mimeTypes).toContain("image/jpeg");
  expect(source.mimeTypes).toContain("text/html");
  expect(source.mimeTypes).toContain("text/html;charset=utf-8");
  expect(source.mimeTypes).toContain("text/plain;charset=utf-8");
  expect(source.mimeTypes).toContain("UTF8_STRING");

  const receive = async (mime: string) => {
    const [reader, writer] = await source.inputOutput.mkfifo();
    source.send(mime, writer);
    const blob = await reader.readBlob();
    return new Uint8Array(await blob.arrayBuffer());
  };

  expect(await receive("image/png")).toEqual(VALID_PNG);
  expect(await receive("image/jpg")).toEqual(VALID_JPEG);
  expect(new TextDecoder().decode(await receive("text/html;charset=utf-8"))).toBe("<b>hello</b>");
  expect(new TextDecoder().decode(await receive("UTF8_STRING"))).toBe("hello");
  // Unknown MIME must still close the pipe cleanly with 0 bytes (never hang the guest).
  expect(await receive("application/x-unknown")).toEqual(new Uint8Array(0));
});

test("Greenfield selection bridge syncs host images/HTML/text to seat and detects same-length content changes", () => {
  const seat = makeFakeSeat();
  let serial = 10;
  const posted: GreenfieldEvent[] = [];
  const bridge = createGreenfieldSelectionBridge(
    seat,
    () => ++serial,
    (ev) => posted.push(ev),
  );
  try {
    const id1 = bridge.requestHostClipboard();
    expect(posted).toEqual([{ type: "clipboard-read", id: id1 }]);

    // Host sends PNG + HTML + text.
    bridge.applyHostClipboard(id1, {
      text: "hello",
      html: "<em>hello</em>",
      mimes: { "image/png": VALID_PNG },
    });
    expect(seat.setCalls).toHaveLength(1);
    expect(seat.selectionDataSource).toBeInstanceOf(HostSelectionDataSource);
    expect(seat.selectionDataSource?.mimeTypes).toContain("image/png");
    expect(seat.selectionDataSource?.mimeTypes).toContain("text/html");
    // Host-originated selection must NOT echo back as clipboard-write.
    expect(posted.filter((e) => e.type === "clipboard-write")).toEqual([]);

    // Identical snapshot is deduplicated.
    const id2 = bridge.requestHostClipboard();
    bridge.applyHostClipboard(id2, {
      text: "hello",
      html: "<em>hello</em>",
      mimes: { "image/png": new Uint8Array(VALID_PNG) },
    });
    expect(seat.setCalls).toHaveLength(1);

    // Same-length different PNG and same-length different text MUST update the seat.
    const id3 = bridge.requestHostClipboard();
    bridge.applyHostClipboard(id3, {
      text: "world",
      html: "<em>world</em>",
      mimes: { "image/png": VALID_PNG_B },
    });
    expect(seat.setCalls).toHaveLength(2);

    // Stale read id is ignored.
    const id4 = bridge.requestHostClipboard();
    const id5 = bridge.requestHostClipboard();
    bridge.applyHostClipboard(id4, { text: "stale" });
    expect(seat.setCalls).toHaveLength(2);
    bridge.applyHostClipboard(id5, { mimes: { "image/jpeg": VALID_JPEG } });
    expect(seat.setCalls).toHaveLength(3);
    expect(seat.selectionDataSource?.mimeTypes).toEqual(["image/jpeg"]);
  } finally {
    bridge.dispose();
  }
});

test("Greenfield selection bridge reads guest image/HTML/text selections with fallback and never wipes on clear", async () => {
  const seat = makeFakeSeat();
  let serial = 1;
  const posted: Array<{ event: GreenfieldEvent; transfer: Transferable[] | undefined }> = [];
  const bridge = createGreenfieldSelectionBridge(
    seat,
    () => ++serial,
    (event, transfer) => {
      posted.push({ event, transfer });
    },
  );
  try {
    // Guest offers corrupt PNG + valid JPEG + HTML + text: bridge falls back to JPEG!
    seat.setGuestSelection(
      makeGuestDataSource({
        "image/png": new Uint8Array([1, 2, 3, 4]),
        "image/jpeg": VALID_JPEG,
        "text/html": new TextEncoder().encode("<p>pic</p>"),
        "text/plain;charset=utf-8": new TextEncoder().encode("pic"),
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(posted).toHaveLength(1);
    expect(posted[0]?.event).toEqual({
      type: "clipboard-write",
      data: {
        text: "pic",
        html: "<p>pic</p>",
        mimes: { "image/jpeg": VALID_JPEG },
      },
    });
    expect(posted[0]?.transfer).toHaveLength(1);

    // Clearing selection or offering only unsupported MIMEs never posts an empty wipe.
    posted.length = 0;
    seat.setGuestSelection(undefined);
    seat.setGuestSelection(makeGuestDataSource({ "application/x-private": new Uint8Array([7]) }));
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(posted).toEqual([]);
  } finally {
    bridge.dispose();
  }
});

test("createPipes enforces byte cap and timeout on guest→host clipboard pipes", async () => {
  const pipes = createPipes(() => {}, { maxBytes: 8, timeoutMs: 30 });

  // Normal multi-chunk transfer succeeds.
  const [reader1, writer1] = pipes.create();
  const pipeId1 = Object.values(writer1).find((v) => typeof v === "number") ?? 1;
  const read1 = reader1.readBlob();
  pipes.hostData(pipeId1, new Uint8Array([1, 2, 3]));
  pipes.hostData(pipeId1, new Uint8Array([4, 5]));
  pipes.hostClose(pipeId1);
  expect(new Uint8Array(await (await read1).arrayBuffer())).toEqual(
    new Uint8Array([1, 2, 3, 4, 5]),
  );

  // Oversized stream rejects immediately and frees chunks.
  const [reader2] = pipes.create();
  const read2 = reader2.readBlob();
  pipes.hostData(2, new Uint8Array(5));
  pipes.hostData(2, new Uint8Array(5));
  const err2 = await read2.then(
    () => null,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  expect(err2).toContain("byte cap");

  // Stalled pipe times out cleanly.
  const [reader3] = pipes.create();
  const err3 = await reader3.readBlob().then(
    () => null,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  expect(err3).toContain("timed out");
});

test("compositor clipboard handler gates reads/writes on focus (including mid-read blur) and supports multi-MIME + text fallback", async () => {
  let focused = false;
  const sent: Array<{ command: GreenfieldCommand; transfer: Transferable[] | undefined }> = [];
  const writeData = mock(() => Promise.resolve());
  const writeText = mock(() => Promise.resolve());
  let resolveRead!: (value: { text?: string; mimes?: Record<string, Uint8Array> } | null) => void;
  const handler = createCompositorClipboardHandler(
    {
      readClipboard: () => Promise.resolve("legacy"),
      writeClipboard: writeText,
      readClipboardData: () =>
        new Promise((resolve) => {
          resolveRead = resolve;
        }),
      writeClipboardData: writeData,
    },
    () => focused,
    (command, transfer) => sent.push({ command, transfer }),
  );

  // Unfocused read returns null immediately; unfocused write is refused.
  await handler.read(1);
  await handler.write({ mimes: { "image/png": VALID_PNG }, text: "secret" });
  expect(sent).toEqual([
    { command: { type: "clipboard-data", id: 1, data: null }, transfer: undefined },
  ]);
  expect(writeData).not.toHaveBeenCalled();

  // Mid-read blur refuses delivery even if the host read resolves with an image.
  focused = true;
  const midBlur = handler.read(2);
  focused = false;
  resolveRead({ mimes: { "image/png": VALID_PNG } });
  await midBlur;
  expect(sent.at(-1)?.command).toEqual({ type: "clipboard-data", id: 2, data: null });

  // Focused read delivers validated binary payload with transferables.
  focused = true;
  const goodRead = handler.read(3);
  resolveRead({ text: "ok", mimes: { "image/png": VALID_PNG } });
  await goodRead;
  expect(sent.at(-1)?.command).toEqual({
    type: "clipboard-data",
    id: 3,
    data: { text: "ok", mimes: { "image/png": VALID_PNG } },
  });
  expect(sent.at(-1)?.transfer).toHaveLength(1);

  // Focused write rejects invalid PNG, passes valid PNG+HTML+text.
  await handler.write({ mimes: { "image/png": new Uint8Array([0, 1, 2]) } });
  expect(writeData).not.toHaveBeenCalled();
  await handler.write({ text: "hi", html: "<b>hi</b>", mimes: { "image/png": VALID_PNG } });
  expect(writeData).toHaveBeenCalledWith({
    text: "hi",
    html: "<b>hi</b>",
    mimes: { "image/png": VALID_PNG },
  });

  // Legacy text-only host (no readClipboardData/writeClipboardData) keeps working.
  const legacySent: GreenfieldCommand[] = [];
  const legacyHandler = createCompositorClipboardHandler(
    { readClipboard: () => Promise.resolve("plain"), writeClipboard: writeText },
    () => true,
    (cmd) => legacySent.push(cmd),
  );
  await legacyHandler.read(9);
  expect(legacySent).toEqual([{ type: "clipboard-data", id: 9, data: { text: "plain" } }]);
  await legacyHandler.write({ text: "plain-out", mimes: { "image/png": VALID_PNG } });
  expect(writeText).toHaveBeenCalledWith("plain-out");
});
