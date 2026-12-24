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
      "This may not be the server you know: its key has changed. If you know why, Filer's Help says how to connect again",
      "EPROTO",
    );
  if (has(/Permission denied|Too many authentication failures/))
    return new YoreError("The server refused the name or password", "EACCES");
  if (has(/Could not resolve hostname/))
    return new YoreError("No computer with this name was found. Check the name", "ENOTFOUND");
  if (has(/Connection refused/))
    return new YoreError("This computer doesn't share files this way", "ECONNREFUSED");
  if (has(/timed out|No route to host|Network is unreachable/))
    return new YoreError("The computer isn't responding", "EHOSTUNREACH");
  if (has(/Connection (?:reset|closed) by/))
    return new YoreError(
      "The server closed the connection. Try again in a few minutes",
      "ENOTCONN",
    );
  if (has(/subsystem request failed/i))
    return new YoreError("This server doesn't share files over SSH", "ENOTSUP");
  const last = said.trim().split("\n").at(-1) ?? "";
  return new YoreError(last || "The connection was lost", "ENOTCONN");
}

/** What ssh asks, and for whom. */
export type SshQuestion =
  /** Whether a server it was never on is the right one. "": it can't be told
   *  which key it has. */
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
    // (One that names nobody shows no key either: it gets no yes.)
    if (!name) return { is: "key", fingerprint: "" };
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

/** Has a question and its answer go through the two pipes. The question ends
 *  with a NUL, which no argument can hold: a shell may write each of its lines
 *  by itself. */
export const ASKPASS = `#!/bin/sh
printf '%s\\000' "$1" > "$YORE_ASK/question" || exit 1
IFS= read -r answer < "$YORE_ASK/answer" && printf '%s\\n' "$answer"
`;

/** Puts the script's questions together, in however many pieces they come:
 *  given the next piece, those that are whole now. */
export function questionReader(): (piece: Uint8Array) => readonly string[] {
  const decoder = new TextDecoder();
  let begun = "";
  return (piece) => {
    const parts = (begun + decoder.decode(piece, { stream: true })).split("\0");
    begun = parts.pop() ?? "";
    return parts;
  };
}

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
      // The kind the user is shown, whatever the settings say.
      FingerprintHash: "sha256",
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
        throw new YoreError(stderr.trim() || `Couldn’t start ssh: ${message}`, "ENOTSUP");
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
    refusal ??= new YoreError("The computer isn't responding", "ETIMEDOUT");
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
  /** What `asked` gets. */
  const replyTo = (asked: string): string => {
    const wanted = readQuestion(asked, names);
    if (wanted.is === "password") return password ?? "";
    if (wanted.is === "key") {
      const { fingerprint } = wanted;
      if (fingerprint && fingerprint === trust) return "yes";
      refusal ??= fingerprint
        ? new YoreError(fingerprint, UNKNOWN_SERVER)
        : new YoreError(
            `Couldn’t read the key of ${host}. Connect to it with ssh in Terminal first`,
            "EPROTO",
          );
      return "no";
    }
    if (wanted.is === "another") {
      // The password, and the yes to a key, are the named server's alone.
      const name = plainName(wanted.name);
      refusal ??= new YoreError(
        wanted.wants === "key"
          ? `This server is reached through “${name}”. Connect to that one with ssh in Terminal first`
          : `${host} is reached through “${name}”, which needs its own password. Set up an SSH key for it`,
        "EPROTO",
      );
      // (Nobody waits for an answer then, and ssh ends by itself.)
      return wanted.wants === "key" ? "no" : "";
    }
    return "";
  };
  /** Answers what ssh asks, until it has nothing more to ask. */
  const answerAll = async () => {
    const heard = new Uint8Array(8192);
    const wholeOf = questionReader();
    for (;;) {
      const { bytesRead } = await asks.read(heard, 0, heard.length, null);
      if (!isAsking) return;
      for (const asked of wholeOf(heard.subarray(0, bytesRead)))
        await tells.write(`${replyTo(asked)}\n`);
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
    ended(new YoreError(`Couldn’t start ssh: ${error.message}`, "ENOTSUP"));
  });
  child.once("close", () => {
    ended(refusal ?? sshFailure(said));
  });
  return stream;
}
