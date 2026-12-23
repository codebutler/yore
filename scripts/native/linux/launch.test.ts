// yore-launch.c itself, built here: which running app a launch goes to.
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openAppInstance, parseLaunch } from "./instance.ts";

const builds = process.platform === "linux" && Bun.which("cc") !== null;
const made: (() => void)[] = [];
afterEach(() => {
  for (const undo of made.splice(0)) undo();
});

/** The launcher with apps `ids` installed, each of which says which one it is. */
function installed(...ids: string[]) {
  const root = mkdtempSync(join(tmpdir(), "yl-"));
  made.push(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const program = join(root, "yore-launch");
  const source = join(import.meta.dir, "yore-launch.c");
  const flags = ["-std=c17", "-D_GNU_SOURCE", `-DYORE_LIB="${root}"`, "-o", program, source];
  expect(Bun.spawnSync(["cc", ...flags]).exitCode).toBe(0);
  for (const id of ids) {
    const app = join(root, "apps", id, `yore-${id}`);
    mkdirSync(dirname(app), { recursive: true });
    writeFileSync(app, '#!/bin/sh\necho "started ${YORE_INSTANCE:-$YORE_APP}"\n');
    chmodSync(app, 0o755);
    symlinkSync(program, join(root, `yore-${id}`));
  }
  const env = { PATH: process.env["PATH"], XDG_RUNTIME_DIR: root };
  const launch = async (id: string, ...args: string[]) => {
    const run = Bun.spawn([join(root, `yore-${id}`), ...args], { env, stdout: "pipe" });
    const said = (await new Response(run.stdout).text()).trim();
    expect(await run.exited).toBe(0);
    return said;
  };
  return { root, launch };
}

test.skipIf(!builds)("a file of the same name in another folder is another app", async () => {
  const { root, launch } = installed("wap");
  const files = ["a", "b"].map((folder) => {
    mkdirSync(join(root, folder));
    const file = join(root, folder, "Notes.wap");
    writeFileSync(file, "");
    return file;
  });
  const [first = "", second = ""] = files;
  const name = (await launch("wap", first)).replace(/^started /, "");
  expect(name).toMatch(/^wap\.[0-9a-f]{16}$/);
  const instance = await openAppInstance(root, name, []);
  made.push(() => {
    instance.close();
  });
  const opened: string[] = [];
  instance.attach({
    open: (request) => void opened.push(request.value),
    quit: () => Promise.resolve(true),
    activate: () => void opened.push("activate"),
  });
  expect(await launch("wap", first, "/x.txt")).toBe("");
  expect(opened).toEqual(["/x.txt"]);
  expect(await launch("wap", second, "/x.txt")).toStartWith("started wap.");
  expect(opened).toEqual(["/x.txt"]);
});

/** An app's socket whose app does `answer` with what it hears. */
async function busy(root: string, id: string, answer: (socket: Socket) => void): Promise<Server> {
  const path = join(root, "yore/apps", `${id}.sock`);
  mkdirSync(dirname(path), { recursive: true });
  const server = createServer((socket) => {
    socket.on("data", (bytes) => {
      if (parseLaunch(bytes)) answer(socket);
    });
    socket.on("error", () => {});
  });
  await new Promise<void>((done) => server.listen(path, done));
  made.push(() => void server.close());
  return server;
}

test.skipIf(!builds)(
  "an app that is slow to answer is not started twice",
  async () => {
    const { root, launch } = installed("text", "calc");
    await busy(root, "text", () => {});
    expect(await launch("text", "/x.txt")).toBe("");
    // One that ends with the launch unread did not take it.
    await busy(root, "calc", (socket) => {
      socket.destroy();
    });
    expect(await launch("calc")).toBe("started calc");
  },
  15_000,
);
