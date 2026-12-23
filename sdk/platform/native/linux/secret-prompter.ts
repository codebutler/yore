// The keyring's prompter: a program that keeps passwords (oo7, GNOME Keyring,
// GnuPG's pinentry) has the desktop ask the user for one, as GNOME's shell
// does for it (`org.gnome.keyring.SystemPrompter`).
//
// A caller names an object of its own. It begins, waits to be told it is its
// turn, and then asks: the answer comes to that object, and it may ask again
// (that password was wrong) until it stops. The answer goes to the program
// that asked alone, and the password in it is sealed (secret-exchange.ts).
// What GNOME's own does is in gcr's gcr-system-prompter.c.
import { DBusError, type DBusConnection, type DBusInterface } from "./dbus/connection.ts";
import { text } from "./dbus/objects.ts";
import { Variant, type DBusValue } from "./dbus/wire.ts";
import { stillKeyring } from "./keyring.ts";
import { plainText } from "./plain-text.ts";
import { beginAgreement, readExchange, seal, writeExchange } from "./secret-exchange.ts";
import type { Turns } from "./turns.ts";

const PROMPTER = "org.gnome.keyring.SystemPrompter";
const PATH = "/org/gnome/keyring/Prompter";
const INTERFACE = "org.gnome.keyring.internal.Prompter";
const BUS = "org.freedesktop.DBus";
/** How long a caller whose turn it is may ask nothing: the others wait. */
const IDLE_MS = 30_000;

/** Who asks, by what it cannot say of itself (keyring.ts). */
export interface SecretAsker {
  /** It is known to be the one that keeps the passwords of this session. */
  readonly keyring: boolean;
  /** The whole path of its program; "" when that cannot be read. */
  readonly program: string;
  /** The process: another one is another asker. */
  readonly process: string;
}

export interface SecretQuestion {
  readonly kind: "password" | "confirm";
  /** The caller's words, each one short line (plain-text.ts). */
  readonly title: string;
  readonly message: string;
  readonly description: string;
  readonly warning: string;
  /** A password is chosen, not told. */
  readonly choosing: boolean;
  /** A box to tick beside the question; "" for none. */
  readonly choice: string;
  readonly chosen: boolean;
  readonly continueLabel: string;
  readonly cancelLabel: string;
  readonly asker: SecretAsker;
}

export interface SecretAnswer {
  /** Empty for a question that wants none. Whoever gets it wipes it. */
  readonly password: Uint8Array;
  readonly chosen: boolean;
}

export interface SecretPrompterOptions {
  readonly turns: Turns;
  /** Asks the user; null when they say no. */
  ask(question: SecretQuestion, signal: AbortSignal): Promise<SecretAnswer | null>;
  /** Who the bus name `sender` is. */
  identify(sender: string): Promise<SecretAsker>;
  readonly idleMs?: number;
}

interface Caller {
  readonly sender: string;
  readonly path: string;
  readonly agreement: ReturnType<typeof beginAgreement>;
  readonly properties: Map<string, DBusValue>;
  readonly ended: AbortController;
  /** Its turn has come, and it may ask. */
  ready: boolean;
  asking: boolean;
  idle: ReturnType<typeof setTimeout> | undefined;
}

/** A value out of its variants: gcr puts one in another. */
function bare(value: DBusValue): DBusValue {
  let held = value;
  while (held instanceof Variant) held = held.value;
  return held;
}

const plain = (value: DBusValue | undefined, most: number) => plainText(text(value), most);
/** A button's name without the mark of its key ("_Unlock"). */
const label = (value: DBusValue | undefined) => plain(value, 24).replace(/_(.)/g, "$1");

/** Answers for the keyring until the returned function runs. Throws when
 *  another prompter does already. */
export async function serveSecretPrompter(
  bus: DBusConnection,
  options: SecretPrompterOptions,
): Promise<() => void> {
  const callers = new Map<string, Caller>();
  const { idleMs = IDLE_MS } = options;

  const tell = (
    { sender, path }: Caller,
    member: string,
    signature = "",
    body: readonly DBusValue[] = [],
  ) =>
    bus.call({
      destination: sender,
      path,
      interface: `${INTERFACE}.Callback`,
      member,
      signature,
      body,
    });
  const ready = (
    caller: Caller,
    reply: "" | "yes" | "no",
    changed: ReadonlyMap<DBusValue, DBusValue>,
    exchange: string,
  ) => {
    // Set before it hears: it may ask again before it says that it has heard.
    caller.ready = true;
    caller.asking = false;
    clearTimeout(caller.idle);
    caller.idle = setTimeout(() => {
      stop(caller, true);
    }, idleMs);
    tell(caller, "PromptReady", "sa{sv}s", [reply, changed, exchange]).catch((error: unknown) => {
      if (over(caller)) return;
      console.warn("[keyring] the program that asked did not take the answer:", String(error));
      stop(caller, false);
    });
  };
  const over = (caller: Caller): boolean => caller.ended.signal.aborted;
  const keyOf = (sender: string, path: string) => `${sender} ${path}`;
  const stop = (caller: Caller, say: boolean) => {
    if (over(caller)) return;
    clearTimeout(caller.idle);
    callers.delete(keyOf(caller.sender, caller.path));
    caller.ended.abort();
    if (say) tell(caller, "PromptDone").catch(() => {});
  };

  /** One question, to its answer. */
  const perform = async (caller: Caller, kind: SecretQuestion["kind"], theirs: Uint8Array) => {
    const at = (name: string) => caller.properties.get(name);
    const choice = plain(at("choice-label"), 80);
    const asker = await options.identify(caller.sender);
    const answer = await options.ask(
      {
        kind,
        title: plain(at("title"), 60),
        message: plain(at("message"), 300),
        description: plain(at("description"), 1000),
        warning: plain(at("warning"), 300),
        choosing: kind === "password" && at("password-new") === true,
        choice,
        chosen: at("choice-chosen") === true,
        continueLabel: label(at("continue-label")),
        cancelLabel: label(at("cancel-label")),
        asker,
      },
      caller.ended.signal,
    );
    try {
      await reply(caller, asker, theirs, { kind, choice }, answer);
    } finally {
      answer?.password.fill(0);
    }
  };
  const reply = async (
    caller: Caller,
    asker: SecretAsker,
    theirs: Uint8Array,
    { kind, choice }: Pick<SecretQuestion, "kind" | "choice">,
    answer: SecretAnswer | null,
  ) => {
    if (over(caller)) return;
    if (answer && asker.keyring) {
      if (!(await stillKeyring((sender) => options.identify(sender), caller.sender, asker)))
        throw new Error("it was not the keyring any more that asked");
      if (over(caller)) return;
    }
    const changed = new Map<DBusValue, DBusValue>();
    if (answer && choice) {
      caller.properties.set("choice-chosen", answer.chosen);
      // In a variant of its own: gcr reads no other.
      changed.set("choice-chosen", new Variant("v", new Variant("b", answer.chosen)));
    }
    let exchange = writeExchange(caller.agreement.publicKey);
    if (answer && kind === "password") {
      const key = caller.agreement.agree(theirs);
      exchange = writeExchange(caller.agreement.publicKey, seal(key, answer.password));
      key.fill(0);
    }
    ready(caller, answer ? "yes" : "no", changed, exchange);
  };

  const invalid = (what: string) => new DBusError("org.freedesktop.DBus.Error.InvalidArgs", what);
  const failed = (what: string) => new DBusError("org.freedesktop.DBus.Error.Failed", what);
  const callerOf = (sender: string | undefined, path: DBusValue | undefined) => {
    const caller = callers.get(keyOf(sender ?? "", text(path)));
    if (!caller) throw failed("Not begun prompting for this prompt callback");
    return caller;
  };

  const methods: DBusInterface["methods"] = {
    BeginPrompting: {
      in: "o",
      out: "",
      call([path], { sender }) {
        if (!sender) throw invalid("Nobody asks");
        const key = keyOf(sender, text(path));
        if (callers.has(key)) throw failed("Already begun prompting for this prompt callback");
        const caller: Caller = {
          sender,
          path: text(path),
          agreement: beginAgreement("modp1536"),
          properties: new Map(),
          ended: new AbortController(),
          ready: false,
          asking: false,
          idle: undefined,
        };
        callers.set(key, caller);
        void options.turns().then((done) => {
          if (over(caller)) {
            done();
            return;
          }
          caller.ended.signal.addEventListener("abort", done, { once: true });
          ready(caller, "", new Map(), writeExchange(caller.agreement.publicKey));
        });
        return undefined;
      },
    },
    PerformPrompt: {
      in: "osa{sv}s",
      out: "",
      call([path, kind, given, exchange], { sender }) {
        const caller = callerOf(sender, path);
        if (!caller.ready || caller.asking)
          throw failed("Already performing a prompt for this prompt callback");
        if (kind !== "password" && kind !== "confirm") throw invalid("Invalid type argument");
        const theirs = readExchange(text(exchange));
        try {
          if (!theirs) throw new Error("no key");
          caller.agreement.agree(theirs.publicKey).fill(0);
        } catch {
          throw invalid("Invalid secret exchange received");
        }
        if (given instanceof Map)
          for (const [name, value] of given as ReadonlyMap<DBusValue, DBusValue>)
            caller.properties.set(text(name), bare(value));
        caller.asking = true;
        clearTimeout(caller.idle);
        perform(caller, kind, theirs.publicKey).catch((error: unknown) => {
          if (over(caller)) return;
          console.error("[keyring] the question got no answer:", String(error));
          stop(caller, true);
        });
        return undefined;
      },
    },
    StopPrompting: {
      in: "o",
      out: "",
      call([path], { sender }) {
        stop(callerOf(sender, path), true);
        return undefined;
      },
    },
  };
  const stops = [
    bus.serve(PATH, [{ name: INTERFACE, methods }]),
    bus.subscribe(
      { sender: BUS, interface: BUS, member: "NameOwnerChanged" },
      ({ body: [name, , owner] = [] }) => {
        if (owner !== "") return;
        for (const caller of callers.values()) if (caller.sender === name) stop(caller, false);
      },
    ),
  ];
  const end = () => {
    for (const each of stops) each();
    for (const caller of callers.values()) stop(caller, true);
  };
  if (!(await bus.own(PROMPTER))) {
    end();
    throw new Error(`Another program answers for ${PROMPTER}`);
  }
  return () => {
    bus.disown(PROMPTER);
    end();
  };
}
