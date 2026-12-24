// The file server (`yore-share network`) as systemd starts it, with its own Bun
// and real connections: who is turned away is hung up on and leaves nothing open,
// and who has no password cannot fill its memory. Runs where the package is
// installed (packaging/arch), as an ordinary user, on this computer's loopback:
//   bun scripts/e2e/linux-share.ts
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  connectSmbClient,
  type SmbByteStream,
  type SmbCredentials,
} from "../../sdk/system/smb/internal/smb-client.ts";
import { ntPasswordHash } from "../../sdk/system/smb/internal/ntlm.ts";
import {
  descriptionFile,
  type SharingDescription,
} from "../../shell/platforms/linux-share/description.ts";

const PORT = 4450;
const MB = 1024 * 1024;
const PASSWORD = "correct horse";
const runtime = mkdtempSync(join(tmpdir(), "yore-run-"));
const papers = mkdtempSync(join(tmpdir(), "yore-papers-"));
mkdirSync(join(runtime, "yore"), { mode: 0o700 });
writeFileSync(join(papers, "note.txt"), "what the owner wrote");

const share = (network: SharingDescription["network"]) => {
  const said: SharingDescription = {
    computer: "Check",
    folders: [{ name: "Papers", path: papers, change: true }],
    network,
    machines: false,
  };
  writeFileSync(descriptionFile(runtime), JSON.stringify(said));
};
const ON = { user: "ada", password: Buffer.from(ntPasswordHash(PASSWORD)).toString("hex") };
share(ON);

// It listens, and becomes the server when the first one comes.
const server = spawn(
  "systemd-socket-activate",
  ["-l", `127.0.0.1:${String(PORT)}`, "-E", `XDG_RUNTIME_DIR=${runtime}`].concat(
    "/usr/bin/yore-share",
    "network",
  ),
  { stdio: "inherit" },
);
const ended = new Promise<never>((_, reject) => {
  server.once("error", reject);
  server.once("exit", (code, signal) => {
    reject(new Error(`The server ended: ${String(code ?? signal)}`));
  });
});
ended.catch(() => {});

const wait = (ms: number) => new Promise((next) => setTimeout(next, ms));
async function until(what: string, isSo: () => boolean, ms = 10_000): Promise<void> {
  for (const end = performance.now() + ms; !isSo(); await wait(50))
    if (performance.now() > end) throw new Error(`Never so: ${what}`);
}
function check(what: string, isSo: boolean, seen: unknown): void {
  console.log(`${isSo ? "ok  " : "FAIL"} ${what} (${String(seen)})`);
  if (!isSo) throw new Error(what);
}

const files = () => readdirSync(`/proc/${String(server.pid)}/fd`).length;
const memory = () => {
  const status = readFileSync(`/proc/${String(server.pid)}/status`, "utf8");
  return (Number(/^VmRSS:\s+(\d+) kB/m.exec(status)?.[1]) * 1024) / MB;
};
/** Whether the kernel asks now and then if the other side is still there. */
const isKeptAlive = () =>
  readFileSync("/proc/net/tcp", "utf8")
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    // Its own end, connected, with the timer that asks.
    .some(
      ([, own, , state, , timer]) =>
        own?.endsWith(`:${PORT.toString(16).toUpperCase()}`) &&
        state === "01" &&
        timer?.startsWith("02:"),
    );

/** A connection from `address`, which is this computer too (127.0.0.0/8). */
async function come(address: string): Promise<Socket> {
  const socket = connect({ port: PORT, host: "127.0.0.1", localAddress: address });
  socket.on("error", () => {});
  socket.resume();
  await new Promise((next) => {
    socket.once("connect", next);
    socket.once("close", next);
  });
  return socket;
}

/** Comes in with a password. `quiet` hears it when a question is not answered
 *  within a while. */
function enter(address: string, credentials: SmbCredentials, quiet?: (socket: Socket) => void) {
  return connectSmbClient({
    host: "127.0.0.1",
    serverName: "CHECK",
    credentials,
    forceDialect: "smb2",
    connectTcp: async () => {
      const socket = await come(address);
      let waiting: ReturnType<typeof setTimeout> | undefined;
      const stream: SmbByteStream = {
        onData: null,
        onClose: null,
        send: (bytes) => {
          socket.write(bytes);
          clearTimeout(waiting);
          if (quiet) waiting = setTimeout(quiet, 300, socket);
        },
        close: () => {
          if (!quiet) socket.destroy();
        },
      };
      socket.on("data", (bytes: Buffer) => {
        clearTimeout(waiting);
        stream.onData?.(new Uint8Array(bytes));
      });
      socket.on("close", () => {
        clearTimeout(waiting);
        stream.onClose?.(false);
      });
      return stream;
    },
  });
}

/** Comes a hundred times, one after the other; how many were hung up on. */
async function turnedAway(address: string): Promise<number> {
  let gone = 0;
  // (A few who stay are enough to know.)
  for (let i = 0; i < 100 && i - gone < 5; i++) {
    const socket = await come(address);
    await Promise.race([
      socket.closed || new Promise((next) => socket.once("close", next)),
      wait(2000),
    ]);
    if (socket.closed) gone++;
    socket.destroy();
  }
  return gone;
}

/** Somebody listens at PORT (state 0A). */
const isListening = () =>
  readFileSync("/proc/net/tcp", "utf8")
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .some(
      ([, own, , state]) => own?.endsWith(`:${PORT.toString(16).toUpperCase()}`) && state === "0A",
    );

async function run(): Promise<void> {
  await until("it listens", isListening);
  const ada = { kind: "user", user: "ada", password: PASSWORD } as const;
  const inside = await enter("127.0.0.2", ada);
  const share1 = await inside.connectShare("Papers");
  const read = async () => new TextDecoder().decode(await share1.readAll("note.txt"));
  check("who has the password reads", (await read()) === "what the owner wrote", "note.txt");
  await wait(500);
  check("a connection is kept alive", isKeptAlive(), "/proc/net/tcp");

  // Eight who say nothing, and then no more from there.
  const idle = await Promise.all(Array.from({ length: 8 }, () => come("127.0.0.3")));
  await wait(500);
  check(
    "eight strangers may wait",
    idle.every(({ closed }) => !closed),
    "127.0.0.3",
  );
  const open = files();
  const full = await turnedAway("127.0.0.3");
  check("the ninth is hung up on", full === 100, `${String(full)} of 100`);
  await wait(500);
  check("and leaves nothing open", files() <= open + 2, `${String(open)} -> ${String(files())}`);

  // From everywhere together there are 32.
  for (const last of [4, 5, 6])
    idle.push(
      ...(await Promise.all(Array.from({ length: 8 }, () => come(`127.0.0.${String(last)}`)))),
    );
  await wait(500);
  const other = await turnedAway("127.0.0.7");
  check("the thirty-third, too", other === 100, `${String(other)} of 100`);
  check("who is in goes on", (await read()) === "what the owner wrote", "note.txt");
  const again = await enter("127.0.0.2", ada);
  check("who was in lately comes in again", true, "127.0.0.2");
  await again.close();
  await until("who says nothing is hung up on", () => idle.every(({ closed }) => closed), 40_000);
  await until("the strangers are gone", () => files() <= open - 8);
  check("who says nothing is hung up on", true, "30 s");

  // While the answer to a wrong password is held back, all that can be sent.
  const before = memory();
  const floods: Socket[] = [];
  const wrong = { kind: "user", user: "ada", password: "wrong" } as const;
  const tries = Array.from({ length: 8 }, () =>
    enter("127.0.0.8", wrong, (socket) => {
      floods.push(socket);
      for (let i = 0; i < 16; i++) socket.write(new Uint8Array(MB));
    }).catch(() => {}),
  );
  await until("all send", () => floods.length === 8);
  let most = memory();
  const measuring = setInterval(() => {
    most = Math.max(most, memory());
  }, 20);
  for (let i = 0; i < 20; i++) {
    if ((await read()) !== "what the owner wrote") throw new Error("Not what was written");
    await wait(50);
  }
  check(
    "a stranger who sends without end takes little memory",
    most - before < 200,
    `${before.toFixed(0)} -> ${most.toFixed(0)} MB`,
  );
  await until("they are hung up on", () => floods.every(({ closed }) => closed), 40_000);
  clearInterval(measuring);
  check("the server stayed small", most - before < 200, `${most.toFixed(0)} MB`);
  await Promise.all(tries);
  await until("nothing of them is open", () => files() <= open - 8);
  check("who is in still reads", (await read()) === "what the owner wrote", "note.txt");

  // Switched off: who is in goes too, and nobody comes in.
  share(null);
  await wait(1000);
  const off = await turnedAway("127.0.0.2");
  check("switched off, everybody is hung up on", off === 100, `${String(off)} of 100`);
  await until("nothing is open", () => files() < open - 8);
}

try {
  await Promise.race([run(), ended]);
} finally {
  server.removeAllListeners("exit");
  server.kill();
}
process.exit(0);
