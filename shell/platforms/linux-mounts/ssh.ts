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
import { plainName } from "../../../sdk/std/plain-name.ts";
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
  if (has(/Connection (?:reset|closed) by/))
    return new YoreError(
      "The server closed the connection. Some do for a while after a wrong password: try again in some minutes",
      "ENOTCONN",
    );
  if (has(/subsystem request failed/i))
    return new YoreError("The server offers no files over SSH", "ENOTSUP");
  const last = said.trim().split("\n").at(-1) ?? "";
  return new YoreError(last || "The connection was lost", "ENOTCONN");
}

/** What ssh asks, and for whom. */
export type SshQuestion =
  /** Whether a server it was never on is the right one. */
  | { readonly is: "key"; readonly fingerprint: string }
  | { readonly is: "password" }
  /** The same of another computer: one on the way there. */
  | { readonly is: "another"; readonly wants: "key" | "password"; readonly name: string }
  | { readonly is: "else" };

/** Who the server is, in ssh's own words (`ssh -G`). Its settings may give it
 *  another name, and another user, than were asked for. */
export function sshNames(settings: string): {
  readonly user: string;
  readonly host: string;
  readonly known: string;
} {
  const all = new Map(
    settings.split("\n").map((line): [string, string] => {
      const at = line.indexOf(" ");
      return [line.slice(0, at), line.slice(at + 1).trim()];
    }),
  );
  const alias = all.get("hostkeyalias");
  const name = all.get("hostname") ?? "";
  const port = all.get("port") ?? "22";
  return {
    user: all.get("user") ?? "",
    host: alias || name,
    known: alias || (port === "22" ? name : `[${name}]:${port}`),
  };
}

/** ssh begins each question with whom it is about; what a server says itself
 *  comes after that. A computer on the way (`ProxyJump`) is asked for by an ssh
 *  of its own, which asks here, too. */
export function readQuestion(
  asked: string,
  { user, host, known }: ReturnType<typeof sshNames>,
): SshQuestion {
  const same = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();
  const key = /^The authenticity of host '(.+?) \(/.exec(asked);
  if (key?.[1] || /continue connecting/i.test(asked)) {
    const name = key?.[1] ?? "";
    return same(name, known)
      ? { is: "key", fingerprint: /\b(SHA256:[A-Za-z0-9+/=]+)/.exec(asked)?.[1] ?? "" }
      : { is: "another", wants: "key", name };
  }
  // (A key's own password is nobody's to type here: ssh tries what else it has.)
  if (/^Enter passphrase/i.test(asked) || !/password/i.test(asked)) return { is: "else" };
  const [, before, after] = /^(?:\(([^()\s]+@[^()\s]+)\) |(\S+@\S+)'s password)/.exec(asked) ?? [];
  const name = before ?? after ?? "";
  // It does not say whose: nobody gets it.
  if (!name) return { is: "else" };
  return same(name, `${user}@${host}`)
    ? { is: "password" }
    : { is: "another", wants: "password", name };
}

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
  const settings = [
    "-T",
    "-x",
    "-a",
    "-p",
    String(port),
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
        password === null ? "gssapi-with-mic,publickey" : "publickey,password,keyboard-interactive",
    }).flatMap(([key, value]) => ["-o", `${key}=${value}`]),
  ];
  const names = sshNames(
    // (It says what its settings come to, and connects to nothing.)
    await promisify(execFile)("ssh", ["-G", ...settings, "--", host], { timeout: BEGIN_MS }).then(
      ({ stdout }) => stdout,
      (error: unknown) => {
        const { stderr = "", message = "" } = error as { stderr?: string; message?: string };
        rmSync(mine, { recursive: true, force: true });
        throw new YoreError(stderr.trim() || `ssh (openssh) cannot run: ${message}`, "ENOTSUP");
      },
    ),
  );
  // Kept open for reading and writing, so that neither side waits for the
  // other to open it.
  const failed = (error: unknown): never => {
    rmSync(mine, { recursive: true, force: true });
    throw error;
  };
  const asks = await open(question, "r+").catch(failed);
  const tells = await open(answer, "r+").catch(async (error: unknown) => {
    await asks.close();
    return failed(error);
  });
  const child = spawn("ssh", [...settings, "-s", "--", host, "sftp"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      LC_ALL: "C",
      SSH_ASKPASS: script,
      SSH_ASKPASS_REQUIRE: "force",
      YORE_ASK: mine,
    },
  });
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
    refusal ??= new YoreError("The computer does not answer", "ETIMEDOUT");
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
      const wanted = readQuestion(asked, names);
      let reply = "";
      if (wanted.is === "password") reply = password ?? "";
      else if (wanted.is === "key") {
        const { fingerprint } = wanted;
        if (fingerprint && fingerprint === trust) reply = "yes";
        else {
          refusal ??= new YoreError(fingerprint || "unknown", UNKNOWN_SERVER);
          reply = "no";
        }
      } else if (wanted.is === "another") {
        // The password, and the yes to a key, are the named server's alone.
        const name = plainName(wanted.name);
        refusal ??= new YoreError(
          wanted.wants === "key"
            ? `The way there leads over “${name}”, where this computer never was. Connect to it once with ssh in Terminal`
            : `“${name}”, on the way there, asks for a password of its own. Yore gives yours to ${host} alone; set up a key for the other one`,
          "EPROTO",
        );
        // (Nobody waits for an answer then, and ssh ends by itself.)
        reply = wanted.wants === "key" ? "no" : "";
      }
      await tells.write(`${reply}\n`);
    }
  };
  answerAll()
    .catch(() => {})
    .then(() => Promise.all([asks.close(), tells.close()]))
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
