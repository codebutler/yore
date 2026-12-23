// Whether a program may use the network: who is asked, when, and what an answer
// is good for. The prompt is the dialog service, stubbed here.

import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";
import type { ProgramSpec } from "../../program/internal/program.ts";

const asked: string[] = [];
let answer: boolean | "once" | "never" | null = true;
// Everything else in the module stays real (a module mock lasts the run).
const real = await import("../../dialog/internal/open-dialog.ts");
await mock.module("../../dialog/internal/open-dialog.ts", () => ({
  ...real,
  openDialog: (opts: { title: string }) => {
    asked.push(opts.title);
    return Promise.resolve(answer);
  },
}));

const { decisionSubject, setPermissionsWorkerTransport } = await import("./permissions.ts");
const { makeProgram } = await import("../../program/internal/program.ts");
const { checkMayStart, importsNetwork, noteScriptEdited, wasWrittenHere } =
  await import("./script-run.ts");
const { revoke } = await import("../../security.ts");
const { checkMayUseNetwork } = await import("./program-network.ts");
const { fetch } = await import("../../../net/http.ts");
const { join } = await import("../../../net/rooms.ts");
const { saveMediaSource } = await import("../../media-save.ts");
const { AudioPlayer } = await import("../../../gui/toolkit.ts");

const saved = new Map<string, "always" | "never">();
const releases: (() => void)[] = [];
beforeAll(() => {
  releases.push(
    bindTestStorage(new Map()),
    setPermissionsWorkerTransport({
      loadPermissions: () =>
        Promise.resolve([...saved].map(([appId, value]) => ({ appId, value }))),
      setPermission: (appId, value) => {
        if (value === "ask") saved.delete(appId);
        else saved.set(appId, value);
        return Promise.resolve();
      },
    }),
  );
});
afterAll(() => {
  for (const release of releases) release();
});
beforeEach(() => {
  saved.clear();
  asked.length = 0;
  answer = true;
});

const NET = 'import "net/http" for Http\n';
const made = (spec: Partial<ProgramSpec>) =>
  makeProgram({ title: "Feeds", path: "", end() {}, ...spec });
const running = (text: string) => made({ source: () => ({ text }) });
const start = (text: string) =>
  checkMayStart({ kind: "script", name: "Feeds", path: "/Home/Downloads/Feeds.wren", text });
const refused = async (use: Promise<void>) => {
  const why = await use.then(
    () => null,
    (error: unknown) => String(error),
  );
  expect(why).toMatch(/not allowed to use the network/);
};

test("the text or a library of it says that a program uses the network", () => {
  expect(importsNetwork(NET)).toBe(true);
  expect(importsNetwork("", { "/a.wrench": 'code: "import \\"net/socket\\" for Socket"' })).toBe(
    true,
  );
  expect(importsNetwork('import "net/rooms" for Rooms')).toBe(true);
  expect(importsNetwork('import "net/chat" for Chat')).toBe(false);
});

test("the question before the first run counts for the network too", async () => {
  const text = `${NET}// one`;
  await start(text);
  await checkMayUseNetwork(running(text));
  expect(asked).toEqual(["Run Script"]);
  const keys = [...saved.keys()].map(decisionSubject);
  expect(keys).toMatchObject([
    { kind: "program", action: "internet", path: "", title: "Feeds" },
    { kind: "script", name: "Feeds" },
  ]);
  // Taken back in Settings, it holds for the program that runs.
  for (const [key] of saved) if (key.startsWith("internet:")) saved.set(key, "never");
  await refused(checkMayUseNetwork(running(text)));
  await start(text);
  await refused(checkMayUseNetwork(running(text)));
  expect(asked).toEqual(["Run Script"]);
});

test("once is for this run, with nothing saved", async () => {
  const text = `${NET}// two`;
  answer = "once";
  await start(text);
  const program = running(text);
  await checkMayUseNetwork(program);
  await checkMayUseNetwork(program);
  expect([asked, saved.size]).toEqual([["Run Script"], 0]);
  await checkMayUseNetwork(running(text));
  expect(asked).toEqual(["Run Script", "Use the Network"]);
});

test("a program that gets there another way is asked about when it does", async () => {
  const text = "// three";
  await start(text);
  const program = running(text);
  await checkMayUseNetwork(program);
  await checkMayUseNetwork(program);
  expect(asked).toEqual(["Run Script", "Use the Network"]);
  // The answer is not another text's.
  answer = "never";
  await refused(checkMayUseNetwork(running("// three, changed")));
  await refused(checkMayUseNetwork(running("// three, changed")));
  expect(asked).toHaveLength(3);
});

test("what was written here is not asked about, but a library from elsewhere is", async () => {
  const text = `${NET}// mine`;
  await noteScriptEdited("file-1", "", text);
  const mine = (imported: string[] = []) =>
    made({ path: "/Home/Documents", source: () => ({ text, imported, edited: true }) });
  await checkMayUseNetwork(mine());
  await checkMayUseNetwork(mine([text]));
  expect(asked).toEqual([]);
  await checkMayUseNetwork(mine(["// theirs"]));
  expect([asked, [...saved.keys()]]).toEqual([
    ["Use the Network"],
    ["internet:/Home/Documents/Feeds"],
  ]);
});

test("a run keeps whose text it was, and no text is nobody's", async () => {
  const text = `${NET}// long`;
  await noteScriptEdited("file-2", "", text);
  const own = wasWrittenHere({ text });
  const program = made({ path: "/Home", source: () => ({ text, own, edited: true }) });
  await noteScriptEdited("file-2", text, `${text}er`);
  await checkMayUseNetwork(program);
  expect(asked).toEqual([]);
  await noteScriptEdited("file-3", "// x", "");
  await noteScriptEdited("file-4", "", "");
  await checkMayUseNetwork(made({ path: "/Home", source: () => ({ text: "", edited: true }) }));
  expect(asked).toEqual(["Use the Network"]);
});

test("a program gives up an Always, never a Never", async () => {
  const program = running("// five");
  await checkMayUseNetwork(program);
  expect([await revoke("internet", { program }), saved.size]).toEqual([true, 0]);
  answer = "never";
  await refused(checkMayUseNetwork(program));
  expect([await revoke("internet", { program }), saved.size]).toEqual([false, 1]);
});

test("a question that was closed is not asked again in that run", async () => {
  answer = null;
  const program = running("// six");
  await refused(checkMayUseNetwork(program));
  await refused(checkMayUseNetwork(program));
  expect([asked, saved.size]).toEqual([["Use the Network"], 0]);
  // Settings can still say yes to it; the next run is asked about again.
  await refused(checkMayUseNetwork(running("// six")));
  expect(asked).toHaveLength(2);
  answer = "never";
  await refused(checkMayUseNetwork(running("// six")));
  for (const key of saved.keys()) saved.set(key, "always");
  await checkMayUseNetwork(program);
  expect(asked).toHaveLength(3);
});

test("a room is not joined, nor a film from the web saved, when refused", async () => {
  answer = "never";
  const program = running("// seven");
  await refused(join("lounge", { program }).then(() => {}));
  const player = new AudioPlayer().source("https://a.example/song.mp3");
  await refused(saveMediaSource(player, "song.mp3", { program }));
  expect(asked).toEqual(["Use the Network"]);
});

test("the desktop's own code, what comes with Yore and a packaged app are not asked", async () => {
  await checkMayUseNetwork(undefined);
  for (const spec of [{ trusted: true }, { shipped: true }, { packaged: true }])
    await checkMayUseNetwork(made(spec));
  expect(asked).toEqual([]);
});

test("a request asks only for another site, and does not go out when refused", async () => {
  const went: string[] = [];
  const network = globalThis.fetch;
  globalThis.fetch = ((address: string) => {
    went.push(address);
    const sentOn = address.includes("moved");
    return Promise.resolve(new Response("ok", { status: sentOn ? 302 : 200 }));
  }) as unknown as typeof globalThis.fetch;
  try {
    answer = "never";
    const program = running("// four");
    await fetch("img/icons/manifest.json", { program });
    await fetch("data:text/plain,hi", { program });
    expect([asked, went.length]).toEqual([[], 2]);
    for (const address of ["https://a.example/x", "//a.example/x", "media-proxy?url=x"])
      await refused(fetch(address, { program }).then(() => {}));
    expect([asked, went.length]).toEqual([["Use the Network"], 2]);
    // What Yore's own address sends on is another address.
    await refused(fetch("img/moved", { program }).then(() => {}));
    expect(went).toHaveLength(3);
    await fetch("https://a.example/x");
    expect(went.at(-1)).toBe("https://a.example/x");
  } finally {
    globalThis.fetch = network;
  }
});
