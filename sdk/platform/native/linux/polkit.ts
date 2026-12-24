// Answering for the user when a program asks for an administrator's
// permission (polkit): the desktop asks who they are, and polkit's own helper,
// which runs as root and reports to polkit itself, checks the password. The
// desktop only passes it on.
import { connect } from "node:net";
import { DBusError, type DBusConnection } from "./dbus/connection.ts";
import { converse, isOneLine, lockedMessage, pamMessage } from "./pam.ts";
import { list, number, properties, text } from "./dbus/objects.ts";
import { Variant, type DBusValue } from "./dbus/wire.ts";
import { createTurns, type Turns } from "./turns.ts";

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
  // Each is a line of its own to the helper.
  if (![options.user, options.cookie].every(isOneLine))
    return Promise.reject(new Error("polkit sent what is no name or cookie"));
  const socket = connect(options.helper);
  socket.on("connect", () => {
    socket.write(`${options.user}\n${options.cookie}\n`);
  });
  return converse(
    {
      input: socket,
      output: socket,
      end: () => {
        socket.destroy();
      },
    },
    options,
  );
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
    /** Shared with whoever else asks for a password. */
    readonly turns?: Turns;
  },
): Promise<() => void> {
  const helper = options.helper ?? POLKIT_HELPER;
  const asking = new Map<string, AbortController>();
  const turns = options.turns ?? createTurns();
  const cancelled = () => new DBusError(`${PK}.Error.Cancelled`, "The user said no");
  const begin = async (
    request: Omit<PermissionRequest, "user">,
    cookie: string,
    uids: number[],
    ending: AbortController,
  ) => {
    const uid = uids.includes(options.uid) ? options.uid : uids[0];
    const user = uid === undefined ? null : await options.userName(uid);
    if (user === null) throw new DBusError(`${PK}.Error.Failed`, "Nobody here may allow it");
    if (ending.signal.aborted) throw cancelled();
    const prompt = options.prompt({ ...request, user });
    let refused = "";
    try {
      for (;;) {
        const said: string[] = [];
        let gaveUp = false;
        let questions = 0;
        const right = await authenticate({
          helper,
          user,
          cookie,
          signal: ending.signal,
          answer: async (question, secret) => {
            questions++;
            const answer = await prompt.ask(
              question,
              secret,
              // One that is locked says so before it asks.
              lockedMessage(said) || refused,
            );
            gaveUp ||= answer === null;
            return answer;
          },
          say: (message) => {
            said.push(message);
          },
        }).catch((error: unknown) => {
          if (gaveUp || ending.signal.aborted) return null;
          throw error;
        });
        if (right) return;
        if (right === null) throw cancelled();
        // Asked again it would say the same, with nobody to stop it.
        if (!questions)
          throw new DBusError(`${PK}.Error.Failed`, pamMessage(said) || "It cannot be asked");
        refused = pamMessage(said) || "Wrong password. Try again.";
      }
    } finally {
      prompt.close();
    }
  };
  /** Only polkit asks: another program's question would be a trap for the
   *  user's password. */
  const fromPolkit = async (sender: string | undefined) => {
    const [owner] = await bus.call({
      destination: "org.freedesktop.DBus",
      path: "/org/freedesktop/DBus",
      interface: "org.freedesktop.DBus",
      member: "GetNameOwner",
      signature: "s",
      body: [PK],
    });
    if (!sender || text(owner) !== sender)
      throw new DBusError("org.freedesktop.DBus.Error.AccessDenied", "Only polkit may ask this");
  };
  const stop = bus.serve(AGENT, [
    {
      name: `${PK}.AuthenticationAgent`,
      methods: {
        BeginAuthentication: {
          in: "sssa{ss}sa(sa{sv})",
          out: "",
          async call([action, message, , , cookie, identities], { sender }) {
            await fromPolkit(sender);
            // From now on: it may be called off while it waits its turn.
            const ending = new AbortController();
            asking.set(text(cookie), ending);
            const done = await turns();
            try {
              await begin(
                { action: text(action), message: text(message) },
                text(cookie),
                identityUids(identities),
                ending,
              );
            } finally {
              asking.delete(text(cookie));
              done();
            }
            return undefined;
          },
        },
        CancelAuthentication: {
          in: "s",
          out: "",
          async call([cookie], { sender }) {
            await fromPolkit(sender);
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
