import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { bindModuleWorkerFactory } from "../../make-worker.ts";
import type { RichEditingHost } from "../rich-editing-host.ts";
import type { RichSelectionFragment } from "../rich-editing-contract.ts";
import { prepareRichClipboardPayload } from "../rich-clipboard-payload.ts";
import { publishRichClipboard } from "./rich-clipboard-publication.ts";

const fragment: RichSelectionFragment = {
  root: {
    nodeType: 11,
    namespace: null,
    attributes: {},
    childNodes: [{ nodeType: 3, namespace: null, attributes: {}, childNodes: [], data: "source" }],
  },
  offsetText: "source",
  revision: 1,
};

class StubClipboardItem {
  constructor(readonly data: { "text/plain": Promise<Blob>; "text/html": Promise<Blob> }) {}
}

function ownerFor(signal: AbortSignal) {
  let deleted = false;
  const copyInput: RichEditingHost["copyInput"] = (write) => write(fragment, signal);
  const owner: Pick<RichEditingHost, "copyInput" | "cutInput"> = {
    copyInput,
    cutInput: async (write) => {
      await write(fragment, signal);
      deleted = true;
    },
  };
  return { owner, wasDeleted: () => deleted };
}

test("cut waits for accepted full-source clipboard bytes", async () => {
  const { owner, wasDeleted } = ownerFor(new AbortController().signal);
  let accept!: () => void;
  const accepted = new Promise<void>((resolve) => {
    accept = resolve;
  });
  let text = "";
  let html = "";
  const writing = publishRichClipboard(
    owner,
    true,
    {
      write: async ([item]) => {
        [text, html] = await Promise.all([
          item.data["text/plain"].then((blob) => blob.text()),
          item.data["text/html"].then((blob) => blob.text()),
        ]);
        await accepted;
      },
    },
    StubClipboardItem,
    () => fixturePromise(() => ({ text: "full source", html: "<p>full source</p>" })),
  );
  await Bun.sleep(0);
  expect(text).toBe("full source");
  expect(html).toBe("<p>full source</p>");
  expect(wasDeleted()).toBe(false);
  accept();
  await writing;
  expect(wasDeleted()).toBe(true);
});

test("aborted worker capture terminates and leaves cut selection intact", async () => {
  const controller = new AbortController();
  let terminated = false;
  const worker = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage() {
      queueMicrotask(() => {
        controller.abort(new Error("retired"));
      });
    },
    terminate() {
      terminated = true;
    },
  };
  const unbind = bindModuleWorkerFactory(() => worker as unknown as Worker);
  try {
    const { owner, wasDeleted } = ownerFor(controller.signal);
    const writing = publishRichClipboard(
      owner,
      true,
      {
        write: async ([item]) => {
          await item.data["text/plain"];
        },
      },
      StubClipboardItem,
      async (_fragment, signal) => prepareRichClipboardPayload(fragment.root, "dom", signal),
    );
    {
      expect(writing).rejects.toThrow("retired");
      await Promise.resolve();
    }
    expect(terminated).toBe(true);
    expect(wasDeleted()).toBe(false);
  } finally {
    await unbind();
  }
});

test("worker error rejects deferred clipboard data and preserves cut", async () => {
  let terminated = false;
  const worker = {
    onmessage: null,
    onerror: null as ((event: ErrorEvent) => void) | null,
    onmessageerror: null,
    postMessage() {
      queueMicrotask(() => worker.onerror?.(new ErrorEvent("error", { message: "worker failed" })));
    },
    terminate() {
      terminated = true;
    },
  };
  const unbind = bindModuleWorkerFactory(() => worker as unknown as Worker);
  try {
    const { owner, wasDeleted } = ownerFor(new AbortController().signal);
    const writing = publishRichClipboard(
      owner,
      true,
      {
        write: async ([item]) => {
          await item.data["text/plain"];
        },
      },
      StubClipboardItem,
      async (_fragment, signal) => prepareRichClipboardPayload(fragment.root, "dom", signal),
    );
    {
      expect(writing).rejects.toThrow("worker failed");
      await Promise.resolve();
    }
    expect(terminated).toBe(true);
    expect(wasDeleted()).toBe(false);
  } finally {
    await unbind();
  }
});

test("rejected clipboard write leaves cut selection intact", async () => {
  const { owner, wasDeleted } = ownerFor(new AbortController().signal);
  const writing = publishRichClipboard(
    owner,
    true,
    {
      write: () => {
        return fixturePromise(() => {
          throw new Error("clipboard denied");
        });
      },
    },
    StubClipboardItem,
    () => fixturePromise(() => ({ text: "full source", html: "<p>full source</p>" })),
  );
  {
    expect(writing).rejects.toThrow("clipboard denied");
    await Promise.resolve();
  }
  expect(wasDeleted()).toBe(false);
});
