import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeVfs } from "../../apps/internal/native-app-vfs.ts";
import { bindFileSystem } from "../../files/internal/files-binding.ts";
import { bindIdentityPersistence } from "../../identity/internal/identity-persistence.ts";
import type { IdentityRecord } from "../../identity/internal/identity-storage.ts";
import { mkdir, write } from "../../files.ts";
import type { NetFsIdentity } from "../../neighbors/identity.ts";
import { recentSharingClients } from "../../sharing/internal/activity.ts";
import { publicRoot, setServingEnabled } from "../config.ts";
import { KIND_GET, PROTOCOL_VERSION, type WebRespPayload } from "../protocol.ts";
import { registerPageVmFactory } from "../render.ts";
import { getLog } from "../request-log.ts";
import { SELF } from "../../yorenet/internal/fabric.ts";
import { handleRequestOn } from "./host.ts";
import type { NetWebActions } from "./lobby.ts";

let home = "";
let vfs: ReturnType<typeof createNativeVfs>;
let unbind: () => void;
let unbindIdentity: () => void;

beforeAll(async () => {
  // Who serves the pages, as the store of this computer's identity keeps it.
  let owner: IdentityRecord | null = null;
  let computer: NetFsIdentity | null = null;
  unbindIdentity = bindIdentityPersistence({
    getIdentity: () => Promise.resolve(structuredClone(owner)),
    setIdentity(record) {
      owner = structuredClone(record);
      return Promise.resolve();
    },
    readNeighborIdentity: () => Promise.resolve(structuredClone(computer)),
    writeNeighborIdentity(record) {
      computer = structuredClone(record);
      return Promise.resolve();
    },
  });
  home = await mkdtemp(join(tmpdir(), "yore-host-"));
  vfs = createNativeVfs({ rootDirectory: home, catalog: [] });
  await vfs.init();
  unbind = bindFileSystem(vfs);
  await mkdir(publicRoot().replace(/\/[^/]*$/, ""));
  await mkdir(publicRoot());
  await write(`${publicRoot()}/index.md`, { type: "webpage", body: "# Home" });
  await write(`${publicRoot()}/script.md`, {
    type: "webpage",
    body: 'before <?wren var secret = "42" ?> after',
  });
  await write(`${publicRoot()}/open.md`, {
    type: "webpage",
    body: 'before <?wren var secret = "42" ',
  });
});
afterAll(async () => {
  unbind();
  unbindIdentity();
  await vfs.dispose();
  await rm(home, { recursive: true, force: true });
});

async function ask(
  path: string,
  peer: string | typeof SELF,
  query: Record<string, string> = {},
): Promise<WebRespPayload> {
  const sent: WebRespPayload[] = [];
  const actions = {
    sendResp: (payload: WebRespPayload) => sent.push(payload),
  } as unknown as NetWebActions;
  await handleRequestOn(
    { v: PROTOCOL_VERSION, reqId: "1", kind: KIND_GET, path, query },
    peer,
    actions,
  );
  const [answer] = sent;
  if (!answer) throw new Error("no answer");
  return answer;
}

test("a page whose script cannot run gives a visitor an error, never its source", async () => {
  registerPageVmFactory(() => Promise.reject(new Error("no Wren here")));
  const answer = await ask("/script.md", "peer-1");
  expect(answer.error).toBe("ERENDER");
  expect(JSON.stringify(answer)).not.toContain("secret");
  expect(answer).not.toHaveProperty("why");
  // The owner reads why, on the page and in the log.
  expect(await ask("/script.md", SELF)).toMatchObject({
    error: "ERENDER",
    why: "no Wren here",
  });
  expect(getLog().at(-1)?.error).toContain("no Wren here");
});

test("a script without its end is an error too", async () => {
  registerPageVmFactory(() =>
    Promise.resolve({ interpret: () => Promise.resolve(), dispose: () => Promise.resolve() }),
  );
  const answer = await ask("/open.md", "peer-1");
  expect(answer.error).toBe("ERENDER");
  expect(JSON.stringify(answer)).not.toContain("secret");
  expect(await ask("/open.md", SELF)).toMatchObject({ why: "Line 1: a script without its ?>" });
});

test("a visitor, who proves nothing here, is noted under nobody's name or key", async () => {
  setServingEnabled(true);
  await ask("/index.md", "bobs-peer-id");
  await ask("/index.md", SELF);
  const recent = recentSharingClients();
  expect(recent.find(({ peer }) => peer === "bobs-peer-id")).toMatchObject({ name: "", key: "" });
  expect(recent.every(({ key }) => key === "")).toBe(true);
  setServingEnabled(false);
});

test("a page whose script machine ends gives an error, not half a page", async () => {
  registerPageVmFactory(() =>
    Promise.resolve({
      interpret: () => Promise.reject(new Error("It took too long")),
      dispose: () => Promise.resolve(),
    }),
  );
  setServingEnabled(true);
  expect(await ask("/script.md", SELF)).toMatchObject({
    error: "ERENDER",
    why: "It took too long",
  });
  setServingEnabled(false);
});

test("a visitor's request that is too long is refused, and is not in the log", async () => {
  setServingEnabled(true);
  const before = getLog().length;
  expect((await ask(`/${"a".repeat(3000)}`, "visitor")).error).toBe("EINVAL");
  expect((await ask("/index.md", "visitor", { all: "a".repeat(300_000) })).error).toBe("EINVAL");
  expect(getLog()).toHaveLength(before);
  expect((await ask("/index.md", "visitor", { page: "2" })).ok).toBe(true);
  setServingEnabled(false);
});

test("a visitor who asks for much at once is told to come back, others are not", async () => {
  let go = () => {};
  const gone = new Promise<void>((resolve) => (go = resolve));
  registerPageVmFactory(() =>
    Promise.resolve({ interpret: () => gone, dispose: () => Promise.resolve() }),
  );
  setServingEnabled(true);
  const waiting = [1, 2, 3, 4].map(() => ask("/script.md", "greedy"));
  expect((await ask("/index.md", "greedy")).error).toBe("EBUSY");
  expect((await ask("/index.md", "patient")).ok).toBe(true);
  go();
  await Promise.all(waiting);
  expect((await ask("/index.md", "greedy")).ok).toBe(true);
  setServingEnabled(false);
});
