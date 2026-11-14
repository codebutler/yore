import { expect, spyOn, test } from "bun:test";
import { recordingEnvironment } from "../sdk/gui/test-environment.ts";
import { initPreviewStamp } from "./preview-stamp.ts";

test("preview metadata retains native coercion order, receivers and watermark text", async () => {
  const host = recordingEnvironment();
  const events: string[] = [];
  const commit = {
    [Symbol.toPrimitive](hint: string) {
      expect(this).toBe(commit);
      events.push(`commit:${hint}`);
      return "abcdef012345";
    },
  };
  const pr = {
    [Symbol.toPrimitive](hint: string) {
      expect(this).toBe(pr);
      events.push(`pr:${hint}`);
      return 42;
    },
  };
  const metadata = {
    get commit() {
      events.push("read commit");
      return commit;
    },
    get pr() {
      events.push("read pr");
      return pr;
    },
  };
  const response = new Response();
  const json = spyOn(response, "json").mockResolvedValue(metadata);
  const fetch = spyOn(globalThis, "fetch").mockResolvedValue(response);
  try {
    await initPreviewStamp(host.environment);
    expect(events).toEqual(["read commit", "read pr", "commit:string", "pr:string"]);
    expect(host.renderer.mounts.at(0)?.root.state.content.text).toBe(
      "PR Preview #42 · Build abcdef01",
    );
  } finally {
    fetch.mockRestore();
    json.mockRestore();
    host.environment.dispose();
  }
});

test("a pending preview cannot mount into a retired desktop", async () => {
  const host = recordingEnvironment();
  const response = Promise.withResolvers<Response>();
  const fetch = spyOn(globalThis, "fetch").mockReturnValue(response.promise);
  const metadata = new Response(JSON.stringify({ pr: 42, commit: "abcdef012345" }));
  try {
    const operation = initPreviewStamp(host.environment);
    expect(fetch).toHaveBeenCalledTimes(1);
    host.environment.dispose();
    response.resolve(metadata);
    await operation;
    expect(host.renderer.mounts).toHaveLength(0);
  } finally {
    response.resolve(metadata);
    fetch.mockRestore();
    host.environment.dispose();
  }
});

test("missing preview metadata stays optional without looking up a desktop", async () => {
  const fetch = spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 404 }));
  try {
    await initPreviewStamp();
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    fetch.mockRestore();
  }
});

test("metadata normalization keeps its original failure even after desktop retirement", async () => {
  const host = recordingEnvironment();
  const response = Promise.withResolvers<Response>();
  const fetch = spyOn(globalThis, "fetch").mockReturnValue(response.promise);
  const failure = new Error("legacy metadata coercion failed");
  const metadata = new Response();
  const json = spyOn(metadata, "json").mockResolvedValue({
    commit: {
      [Symbol.toPrimitive]() {
        throw failure;
      },
    },
  });
  try {
    const operation = initPreviewStamp(host.environment);
    host.environment.dispose();
    response.resolve(metadata);
    try {
      await operation;
      throw new Error("metadata failure must remain visible");
    } catch (error) {
      expect(error).toBe(failure);
    }
    expect(host.renderer.mounts).toHaveLength(0);
  } finally {
    response.resolve(metadata);
    fetch.mockRestore();
    json.mockRestore();
    host.environment.dispose();
  }
});
