// Talking to greetd, the service that lets users in: a login screen says who
// it is, passes on what PAM asks and what the user answers, and names the
// session to start. greetd starts it once the login screen has ended.
//
// A message is its length (32 bits, this computer's own order) and JSON.
// greetd answers each request once, in turn. Nothing here logs an answer.
import { createConnection } from "node:net";
import { endianness } from "node:os";

const LITTLE = endianness() === "LE";
/** Far more than it ever says; a length beyond it is no greetd. */
const LONGEST = 1024 * 1024;

/** What greetd says next, on the way to a login. */
export type GreetdStep =
  /** Everybody is convinced: a session can be started. */
  | { readonly kind: "ready" }
  /** Wants an answer; a secret one is not to be shown. */
  | { readonly kind: "question"; readonly text: string; readonly secret: boolean }
  /** Wants to be shown, and answered with null. */
  | { readonly kind: "message"; readonly text: string; readonly error: boolean };

/** greetd said no. */
export class GreetdError extends Error {
  override readonly name = "GreetdError";
  constructor(
    message: string,
    /** The login failed (a wrong password); else greetd itself could not. */
    readonly refused: boolean,
  ) {
    super(message);
  }
}

export interface Greetd {
  /** Begins to let `user` in. One already begun has to be cancelled first. */
  create(user: string): Promise<GreetdStep>;
  answer(answer: string | null): Promise<GreetdStep>;
  /** Has `command` started as the user, once this program ends. */
  start(command: readonly string[], environment: readonly string[]): Promise<void>;
  cancel(): Promise<void>;
  close(): void;
}

/** The bytes to and from greetd. */
export interface GreetdStream {
  write(data: Uint8Array): void;
  onData(listener: (data: Uint8Array) => void): void;
  /** Hears the end once, with why where it is known. */
  onEnd(listener: (error?: Error) => void): void;
  end(): void;
}

export function frame(message: unknown): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(message));
  const bytes = new Uint8Array(4 + body.length);
  new DataView(bytes.buffer).setUint32(0, body.length, LITTLE);
  bytes.set(body, 4);
  return bytes;
}

/** Hands each whole message of a stream to `heard`, however it is cut up. */
export function createDeframer(heard: (message: unknown) => void): (data: Uint8Array) => void {
  let unread = new Uint8Array();
  return (data) => {
    const all = new Uint8Array(unread.length + data.length);
    all.set(unread);
    all.set(data, unread.length);
    unread = all;
    while (unread.length >= 4) {
      const size = new DataView(unread.buffer, unread.byteOffset).getUint32(0, LITTLE);
      if (size > LONGEST) throw new Error("This is not greetd");
      if (unread.length < 4 + size) return;
      const body = unread.subarray(4, 4 + size);
      unread = unread.slice(4 + size);
      heard(JSON.parse(new TextDecoder().decode(body)));
    }
  };
}

function readStep(message: unknown): GreetdStep {
  const said = (typeof message === "object" && message !== null ? message : {}) as Readonly<
    Record<string, unknown>
  >;
  const field = (name: string) => {
    const value = said[name];
    return typeof value === "string" ? value : "";
  };
  switch (field("type")) {
    case "success":
      return { kind: "ready" };
    case "error":
      throw new GreetdError(field("description"), field("error_type") === "auth_error");
    case "auth_message": {
      const text = field("auth_message");
      const type = field("auth_message_type");
      if (type === "visible" || type === "secret")
        return { kind: "question", text, secret: type === "secret" };
      if (type === "info" || type === "error")
        return { kind: "message", text, error: type === "error" };
    }
  }
  throw new Error("greetd said something unknown");
}

export function talkToGreetd(stream: GreetdStream): Greetd {
  let waiting: { resolve(step: GreetdStep): void; reject(error: Error): void } | null = null;
  let gone: Error | null = null;
  const lost = (error: Error) => {
    if (gone) return;
    gone = error;
    stream.end();
    waiting?.reject(error);
    waiting = null;
  };
  const deframe = createDeframer((message) => {
    const asked = waiting;
    if (!asked) throw new Error("greetd answered what it was not asked");
    waiting = null;
    try {
      asked.resolve(readStep(message));
    } catch (error) {
      asked.reject(error as Error);
      if (!(error instanceof GreetdError)) throw error;
    }
  });
  stream.onData((data) => {
    try {
      deframe(data);
    } catch (error) {
      lost(error as Error);
    }
  });
  stream.onEnd((error) => {
    lost(new Error(`greetd is gone${error ? `: ${error.message}` : ""}`));
  });
  /** The last request: the next waits for its answer. */
  let last: Promise<unknown> = Promise.resolve();
  const ask = (request: Readonly<Record<string, unknown>>): Promise<GreetdStep> => {
    const send = () =>
      new Promise<GreetdStep>((resolve, reject) => {
        if (gone) {
          reject(gone);
          return;
        }
        waiting = { resolve, reject };
        stream.write(frame(request));
      });
    const done = last.then(send, send);
    last = done;
    // Heard by whoever asked.
    last.catch(() => {});
    return done;
  };
  return {
    create: (user) => ask({ type: "create_session", username: user }),
    answer: (answer) =>
      ask({ type: "post_auth_message_response", ...(answer === null ? {} : { response: answer }) }),
    async start(command, environment) {
      await ask({ type: "start_session", cmd: command, env: environment });
    },
    async cancel() {
      await ask({ type: "cancel_session" });
    },
    close() {
      lost(new Error("It was closed"));
    },
  };
}

/** Connects to the greetd that started this program (`$GREETD_SOCK`). */
export function connectGreetd(path: string): Promise<Greetd> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    socket.once("error", reject);
    socket.once("connect", () => {
      socket.off("error", reject);
      let why: Error | undefined;
      socket.on("error", (error) => {
        why = error;
      });
      resolve(
        talkToGreetd({
          write: (data) => void socket.write(data),
          onData: (listener) => void socket.on("data", listener),
          onEnd(listener) {
            socket.on("close", () => {
              listener(why);
            });
          },
          end: () => {
            socket.destroy();
          },
        }),
      );
    });
  });
}

/** Ends whatever login is begun, whoever began it. greetd does it once PAM
 *  lets it: that may be after `within` ms, or when this program is gone. */
export async function cancelGreetd(path: string, within: number): Promise<void> {
  const greetd = await connectGreetd(path);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      greetd.cancel(),
      new Promise((resolve) => {
        timer = setTimeout(resolve, within);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    greetd.close();
  }
}
