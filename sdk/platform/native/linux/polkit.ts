// Answering for the user when a program asks for an administrator's
// permission (polkit): the desktop asks who they are, and polkit's own helper,
// which runs as root and reports to polkit itself, checks the password. The
// desktop only passes it on.
import { connect } from "node:net";
import { DBusError, type DBusConnection } from "./dbus/connection.ts";
import { list, number, properties, text } from "./dbus/objects.ts";
import { Variant, type DBusValue } from "./dbus/wire.ts";

const PK = "org.freedesktop.PolicyKit1";
const AGENT = "/computer/yore/PolkitAgent";
export const POLKIT_HELPER = "/run/polkit/agent-helper.socket";

export interface PermissionRequest {
  /** What a program wants, as polkit words it. */
  readonly message: string;
  /** The action's name (`org.freedesktop.udisks2.loop-setup`). */
  readonly action: string;
  /** Whose password. */
  readonly user: string;
}

export interface PermissionPrompt {
  /** Asks, and again with why the last answer was not taken. Null: the user
   *  said no. */
  ask(question: string, secret: boolean, refused: string): Promise<string | null>;
  close(): void;
}

/** Those who may answer, by uid (groups are left out: a group has no
 *  password). */
export function identityUids(value: DBusValue | undefined): number[] {
  return list(value).flatMap((identity) => {
    const [kind, details] = list(identity);
    return kind === "unix-user" ? [number(properties(details)["uid"])] : [];
  });
}

/** One try with polkit's helper: true when the password was right. */
export function authenticate(options: {
  readonly helper: string;
  readonly user: string;
  readonly cookie: string;
  readonly signal: AbortSignal;
  /** The answer to what the helper asks; null gives up. */
  readonly answer: (question: string, secret: boolean) => Promise<string | null>;
  /** Something it says (a fingerprint reader's "Swipe your finger"). */
  readonly say?: (message: string) => void;
}): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const socket = connect(options.helper);
    let unread = "";
    let done = false;
    const end = (finish: () => void) => {
      if (done) return;
      done = true;
      options.signal.removeEventListener("abort", stop);
      socket.destroy();
      finish();
    };
    const stop = () => {
      end(() => {
        reject(new Error("It was called off"));
      });
    };
    const heard = (line: string) => {
      const at = line.indexOf(" ");
      const kind = at < 0 ? line : line.slice(0, at);
      const said = at < 0 ? "" : line.slice(at + 1);
      if (kind === "PAM_PROMPT_ECHO_OFF" || kind === "PAM_PROMPT_ECHO_ON")
        options.answer(said.trim(), kind === "PAM_PROMPT_ECHO_OFF").then(
          (answer) => {
            // A line of its own ends the answer, so one may not hold another.
            if (answer === null || ["\r", "\n", "\0"].some((end) => answer.includes(end))) stop();
            else if (!done) socket.write(`${answer}\n`);
          },
          (error: unknown) => {
            end(() => {
              reject(error instanceof Error ? error : new Error(String(error)));
            });
          },
        );
      else if (kind === "PAM_ERROR_MSG" || kind === "PAM_TEXT_INFO") options.say?.(said);
      else if (kind === "SUCCESS" || kind === "FAILURE")
        end(() => {
          resolve(kind === "SUCCESS");
        });
    };
    options.signal.addEventListener("abort", stop, { once: true });
    if (options.signal.aborted) stop();
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      socket.write(`${options.user}\n${options.cookie}\n`);
    });
    socket.on("data", (data: string) => {
      const lines = (unread + data).split("\n");
      unread = lines.pop() ?? "";
      for (const line of lines) heard(line);
    });
    socket.on("error", (error) => {
      end(() => {
        reject(error);
      });
    });
    socket.on("close", () => {
      end(() => {
        resolve(false);
      });
    });
  });
}

/** Answers for the session `session` until the returned function runs. */
export async function servePolkitAgent(
  bus: DBusConnection,
  options: {
    readonly session: string;
    readonly uid: number;
    /** The name of the user `uid`, null when there is none. */
    readonly userName: (uid: number) => Promise<string | null>;
    readonly prompt: (request: PermissionRequest) => PermissionPrompt;
    readonly helper?: string;
    readonly locale?: string;
  },
): Promise<() => void> {
  const helper = options.helper ?? POLKIT_HELPER;
  const asking = new Map<string, AbortController>();
  /** One at a time: two dialogs would not say which password is whose. */
  let last: Promise<unknown> = Promise.resolve();
  const begin = async (
    request: Omit<PermissionRequest, "user">,
    cookie: string,
    uids: number[],
  ) => {
    const uid = uids.includes(options.uid) ? options.uid : uids[0];
    const user = uid === undefined ? null : await options.userName(uid);
    if (user === null) throw new DBusError(`${PK}.Error.Failed`, "Nobody here may allow it");
    const ending = new AbortController();
    asking.set(cookie, ending);
    const prompt = options.prompt({ ...request, user });
    let refused = "";
    try {
      for (;;) {
        let said = "";
        let gaveUp = false;
        const right = await authenticate({
          helper,
          user,
          cookie,
          signal: ending.signal,
          answer: async (question, secret) => {
            const answer = await prompt.ask(question, secret, refused);
            gaveUp ||= answer === null;
            return answer;
          },
          say: (message) => {
            said = message;
          },
        }).catch((error: unknown) => {
          if (gaveUp || ending.signal.aborted) return null;
          throw error;
        });
        if (right) return;
        if (right === null) throw new DBusError(`${PK}.Error.Cancelled`, "The user said no");
        refused = said || "That password is not right.";
      }
    } finally {
      prompt.close();
      asking.delete(cookie);
    }
  };
  const stop = bus.serve(AGENT, [
    {
      name: `${PK}.AuthenticationAgent`,
      methods: {
        BeginAuthentication: {
          in: "sssa{ss}sa(sa{sv})",
          out: "",
          async call([action, message, , , cookie, identities]) {
            const work = () =>
              begin(
                { action: text(action), message: text(message) },
                text(cookie),
                identityUids(identities),
              );
            const mine = last.then(work, work);
            last = mine.catch(() => {});
            await mine;
            return undefined;
          },
        },
        CancelAuthentication: {
          in: "s",
          out: "",
          call([cookie]) {
            asking.get(text(cookie))?.abort();
            return undefined;
          },
        },
      },
    },
  ]);
  const authority = (member: string, signature: string, more: readonly DBusValue[]) =>
    bus.call({
      destination: PK,
      path: "/org/freedesktop/PolicyKit1/Authority",
      interface: `${PK}.Authority`,
      member,
      signature: `(sa{sv})${signature}`,
      body: [
        ["unix-session", new Map([["session-id", new Variant("s", options.session)]])],
        ...more,
      ],
    });
  try {
    await authority("RegisterAuthenticationAgent", "ss", [options.locale ?? "C", AGENT]);
  } catch (error) {
    stop();
    throw error;
  }
  return () => {
    authority("UnregisterAuthenticationAgent", "s", [AGENT]).catch(() => {});
    for (const each of asking.values()) each.abort();
    stop();
  };
}
