import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DBusCall, DBusConnection, DBusInterface } from "./dbus/connection.ts";
import { Variant, type DBusValue } from "./dbus/wire.ts";
import { servePolkitAgent, type PermissionRequest } from "./polkit.ts";

let folder = "";
let helper: Server;
/** What the helper was told: who, for which cookie, with which answers. */
let told: string[][];
beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "yore-polkit-"));
  told = [];
  helper = createServer((socket) => {
    const lines: string[] = [];
    told.push(lines);
    socket.setEncoding("utf8");
    socket.on("data", (data: string) => {
      lines.push(...data.split("\n").filter(Boolean));
      if (lines.length === 2) socket.write("PAM_PROMPT_ECHO_OFF Password: \n");
      if (lines.length === 3) socket.end(lines[2] === "right" ? "SUCCESS\n" : "FAILURE\n");
    });
    socket.on("error", () => {});
  });
  await new Promise<void>((ready) => helper.listen(join(folder, "helper"), ready));
});
afterEach(() => {
  helper.close();
  rmSync(folder, { recursive: true, force: true });
});

async function agent(answers: (string | null)[]) {
  const calls: DBusCall[] = [];
  let served: readonly DBusInterface[] = [];
  const bus = {
    call: (call: DBusCall) => {
      if (call.member === "GetNameOwner") return Promise.resolve([":1.7"]);
      calls.push(call);
      return Promise.resolve([]);
    },
    serve: (_path: string, interfaces: readonly DBusInterface[]) => {
      served = interfaces;
      return () => {
        served = [];
      };
    },
  } as unknown as DBusConnection;
  const requests: PermissionRequest[] = [];
  const refusals: string[] = [];
  let open = 0;
  const stop = await servePolkitAgent(bus, {
    session: "4",
    uid: 1000,
    userName: (uid) => Promise.resolve(uid === 1000 ? "ada" : uid === 0 ? "root" : null),
    helper: join(folder, "helper"),
    prompt: (request) => {
      requests.push(request);
      open += 1;
      return {
        ask: (_question, _secret, refused) => {
          refusals.push(refused);
          const answer = answers.shift();
          return answer === undefined ? new Promise(() => {}) : Promise.resolve(answer);
        },
        close: () => {
          open -= 1;
        },
      };
    },
  });
  const user = (uid: number): DBusValue => ["unix-user", new Map([["uid", new Variant("u", uid)]])];
  const invoke = (member: string, args: readonly DBusValue[], sender = ":1.7") =>
    served[0]?.methods?.[member]?.call(args, { sender } as never);
  const begin = (cookie: string, uids: readonly number[], sender?: string) =>
    Promise.resolve(
      invoke(
        "BeginAuthentication",
        ["org.x.do", "Do it?", "", new Map(), cookie, uids.map(user)],
        sender,
      ),
    ).then(
      () => "allowed",
      (error: unknown) => String((error as { code?: string }).code),
    );
  return { begin, invoke, calls, requests, refusals, stop, opened: () => open };
}

test("the right password allows it, and a wrong one is asked for again", async () => {
  const it = await agent(["wrong", "right"]);
  expect(it.calls[0]).toMatchObject({
    member: "RegisterAuthenticationAgent",
    signature: "(sa{sv})ss",
  });
  expect(await it.begin("c1", [0, 1000])).toBe("allowed");
  expect(it.requests).toEqual([{ action: "org.x.do", message: "Do it?", user: "ada" }]);
  expect(told).toEqual([
    ["ada", "c1", "wrong"],
    ["ada", "c1", "right"],
  ]);
  expect(it.refusals).toEqual(["", "Wrong password. Try again."]);
  expect(it.opened()).toBe(0);
  it.stop();
  expect(it.calls.at(-1)?.member).toBe("UnregisterAuthenticationAgent");
});

test("a locked account is said to be as soon as its password is asked for", async () => {
  helper.removeAllListeners("connection");
  helper.on("connection", (socket) => {
    socket.on("error", () => {});
    socket.once("data", () => {
      socket.write("PAM_TEXT_INFO The account is locked due to 3 failed logins.\n");
      socket.write("PAM_TEXT_INFO (10 minutes left to unlock)\nPAM_PROMPT_ECHO_OFF Password: \n");
      socket.once("data", () => socket.end("FAILURE\n"));
    });
  });
  const it = await agent(["right", null]);
  expect(await it.begin("c1", [1000])).toBe("org.freedesktop.PolicyKit1.Error.Cancelled");
  const locked = "Too many wrong passwords. Try again in 10 minutes.";
  expect(it.refusals).toEqual([locked, locked]);
});

test("no is an answer, and so is the program giving up", async () => {
  const it = await agent([null]);
  expect(await it.begin("c1", [1000])).toBe("org.freedesktop.PolicyKit1.Error.Cancelled");
  const waiting = it.begin("c2", [0]);
  while (it.refusals.length < 2) await Bun.sleep(5);
  expect(it.requests.at(-1)?.user).toBe("root");
  await it.invoke("CancelAuthentication", ["c2"]);
  expect(await waiting).toBe("org.freedesktop.PolicyKit1.Error.Cancelled");
  expect(it.opened()).toBe(0);
  expect(await it.begin("c3", [])).toBe("org.freedesktop.PolicyKit1.Error.Failed");
});

test("only polkit may ask", async () => {
  const it = await agent(["right"]);
  expect(await it.begin("c1", [1000], ":1.99")).toBe("org.freedesktop.DBus.Error.AccessDenied");
  expect(it.requests).toEqual([]);
  expect(await it.begin("c1\nada", [1000])).not.toBe("allowed");
  expect(told).toEqual([]);
});

test("a password cannot smuggle a second line in", async () => {
  const it = await agent(["right\nmore"]);
  expect(await it.begin("c1", [1000])).not.toBe("allowed");
  expect(told).toEqual([["ada", "c1"]]);
});

test("a helper that ends without a question is not asked again and again", async () => {
  helper.removeAllListeners("connection");
  let times = 0;
  helper.on("connection", (socket) => {
    times += 1;
    socket.end("FAILURE\n");
  });
  const it = await agent([]);
  expect(await it.begin("c1", [1000])).toBe("org.freedesktop.PolicyKit1.Error.Failed");
  expect(times).toBe(1);
});

test("one called off while another is asked is never asked", async () => {
  const it = await agent([]);
  const first = it.begin("c1", [1000]);
  while (it.refusals.length < 1) await Bun.sleep(5);
  const second = it.begin("c2", [1000]);
  await Bun.sleep(5);
  await it.invoke("CancelAuthentication", ["c2"]);
  await it.invoke("CancelAuthentication", ["c1"]);
  expect(await first).toBe("org.freedesktop.PolicyKit1.Error.Cancelled");
  expect(await second).toBe("org.freedesktop.PolicyKit1.Error.Cancelled");
  expect(it.requests).toHaveLength(1);
});
