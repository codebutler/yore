// The connection to an SSH server: the computer's own `ssh`, so that the user's
// keys, agent, `~/.ssh/config` and `known_hosts` count here as they do in a
// terminal. What it asks (a password, whether a new server is the right one)
// comes back through a small script (`SSH_ASKPASS`) and two pipes, in a folder
// that only this user can enter; no password is in an argument or in the
// environment.
import { execFile, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { UNKNOWN_SERVER } from "../../../sdk/platform/file-servers.ts";
import { YoreError } from "../../../sdk/std/errors.ts";
import type { ByteStream } from "./sftp-client.ts";

const CONNECT_S = 8;
/** With who the user is, too. */
const BEGIN_MS = 20_000;

export interface SshServer {
  readonly host: string;
  /** Where it is, when only Avahi knows its name. */
  readonly address: string | null;
  readonly port: number;
  /** "" as ssh itself would have it. */
  readonly user: string;
  /** Null: whatever keys there are. */
  readonly password: string | null;
  /** The fingerprint of a server's key that the user said yes to. */
  readonly trust: string;
}

/** What ssh says on its way out, as the user should hear it. */
export function sshFailure(said: string): YoreError {
  const has = (word: RegExp) => word.test(said);
  if (has(/HOST IDENTIFICATION HAS CHANGED/))
    return new YoreError(
      "The server's key is another one than the last time. Somebody may be in its place, or it was set up anew. If you know why, remove its old key with “ssh-keygen -R” and try again",
      "EPROTO",
    );
  if (has(/Permission denied|Too many authentication failures/))
    return new YoreError("The server wants another name or password", "EACCES");
  if (has(/Could not resolve hostname/))
    return new YoreError("There is no computer of this name here", "ENOTFOUND");
  if (has(/Connection refused/))
    return new YoreError("The computer is there, but shares no files this way", "ECONNREFUSED");
  if (has(/timed out|No route to host|Network is unreachable/))
    return new YoreError("The computer does not answer", "EHOSTUNREACH");
  if (has(/subsystem request failed/i))
    return new YoreError("The server offers no files over SSH", "ENOTSUP");
  const last = said.trim().split("\n").at(-1) ?? "";
  return new YoreError(last || "The connection was lost", "ENOTCONN");
}

/** The fingerprint in ssh's question whether to go on. */
export const fingerprintIn = (question: string): string =>
  /\b(SHA256:[A-Za-z0-9+/=]+)/.exec(question)?.[1] ?? "";

const ASKPASS = `#!/bin/sh
printf '%s' "$1" > "$YORE_ASK/question" || exit 1
IFS= read -r answer < "$YORE_ASK/answer" && printf '%s\\n' "$answer"
`;

/** `folder`: where only this user can enter (the runtime folder). */
export async function connectSsh(server: SshServer, folder: string): Promise<ByteStream> {
  const { host, address, port, user, password, trust } = server;
  const mine = mkdtempSync(join(folder, ".ssh-"));
  const [script, question, answer] = ["ask", "question", "answer"].map((name) => join(mine, name));
  if (!script || !question || !answer) throw new Error("no names");
  writeFileSync(script, ASKPASS, { mode: 0o700 });
  await promisify(execFile)("mkfifo", ["-m", "600", question, answer]);
  // Kept open for reading and writing, so that neither side waits for the
  // other to open it.
  const asks = await open(question, "r+");
  const tells = await open(answer, "r+");
  const child = spawn(
    "ssh",
    [
      ...["-T", "-x", "-a", "-p", String(port)],
      ...(user ? ["-l", user] : []),
      ...Object.entries({
        ConnectTimeout: String(CONNECT_S),
        ...(address !== null && { HostName: address, HostKeyAlias: host }),
        ServerAliveInterval: "5",
        ServerAliveCountMax: "2",
        NumberOfPasswordPrompts: "1",
        StrictHostKeyChecking: "ask",
        ClearAllForwardings: "yes",
        PermitLocalCommand: "no",
        ControlMaster: "no",
        ControlPath: "none",
        // A key's own password would be asked for each time: keys that are
        // open already count.
        PreferredAuthentications:
          password === null
            ? "gssapi-with-mic,publickey"
            : "publickey,password,keyboard-interactive",
      }).flatMap(([key, value]) => ["-o", `${key}=${value}`]),
      "-s",
      "--",
      host,
      "sftp",
    ],
    {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        LC_ALL: "C",
        SSH_ASKPASS: script,
        SSH_ASKPASS_REQUIRE: "force",
        YORE_ASK: mine,
      },
    },
  );
  let said = "";
  let refusal: YoreError | null = null;
  let isOver = false;
  let isAsking = true;
  /** It asks nothing any more: what waits for a question is let go. */
  const stopAsking = () => {
    if (!isAsking) return;
    isAsking = false;
    clearTimeout(late);
    void asks.write("\n").catch(() => {});
  };
  const late = setTimeout(() => {
    refusal = new YoreError("The computer does not answer", "ETIMEDOUT");
    child.kill();
  }, BEGIN_MS);
  const stream: ByteStream = {
    onData: null,
    onClose: null,
    send: (bytes) => {
      child.stdin.write(bytes);
    },
    close: () => {
      child.kill();
    },
  };
  const clean = () => {
    isOver = true;
    stopAsking();
    rmSync(mine, { recursive: true, force: true });
  };
  /** Answers what ssh asks, until it has nothing more to ask. */
  const answerAll = async () => {
    const heard = new Uint8Array(8192);
    for (;;) {
      const { bytesRead } = await asks.read(heard, 0, heard.length, null);
      if (!isAsking) return;
      const asked = new TextDecoder().decode(heard.subarray(0, bytesRead));
      const fingerprint = fingerprintIn(asked);
      // (A key's own password is nobody's to type here: ssh tries what else it
      // has.)
      let reply = "";
      if (/continue connecting/i.test(asked)) {
        if (fingerprint && fingerprint === trust) reply = "yes";
        else {
          refusal = new YoreError(fingerprint || "unknown", UNKNOWN_SERVER);
          reply = "no";
        }
      } else if (/password/i.test(asked) && !/passphrase/i.test(asked)) reply = password ?? "";
      await tells.write(`${reply}\n`);
    }
  };
  answerAll()
    .finally(() => Promise.all([asks.close(), tells.close()]))
    .catch(() => {});
  child.stderr.on("data", (bytes: Uint8Array) => {
    said = (said + new TextDecoder().decode(bytes)).slice(-4000);
  });
  child.stdout.on("data", (bytes: Uint8Array) => {
    stopAsking();
    stream.onData?.(bytes);
  });
  // A write to one that has ended: its end says why.
  child.stdin.on("error", () => {});
  const ended = (why: Error) => {
    if (isOver) return;
    clean();
    stream.onClose?.(why);
  };
  child.once("error", (error) => {
    ended(new YoreError(`ssh (openssh) cannot run: ${error.message}`, "ENOTSUP"));
  });
  child.once("close", () => {
    ended(refusal ?? sshFailure(said));
  });
  return stream;
}
