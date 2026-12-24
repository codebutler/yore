// The update service on the system bus (`computer.yore.Updates`): what
// `yore-updates`, which runs as root, says of itself, and all that can be
// asked of it. No call names a file or an option, and a package only from the
// list that is built into the service (`optional-packages.ts`).
import type { UpdatePhase, UpdateRun } from "../../system-updates.ts";
import { DBusError, type DBusConnection } from "./dbus/connection.ts";
import { list, number, properties, text, type Properties } from "./dbus/objects.ts";
import { Variant, type DBusValue } from "./dbus/wire.ts";

export const UPDATES_BUS_NAME = "computer.yore.Updates";
/** What the names of the service's own errors begin with. */
export const UPDATES_ERROR = `${UPDATES_BUS_NAME}.Error.`;
export const UPDATES_PATH = "/computer/yore/Updates";
const PROPERTIES = "org.freedesktop.DBus.Properties";
const BUS = "org.freedesktop.DBus";

/** What polkit asks about, by what is done (session/computer.yore.updates.policy). */
export const UPDATE_ACTIONS = {
  update: "computer.yore.updates.update",
  "go-back": "computer.yore.updates.go-back",
  install: "computer.yore.updates.install",
} as const satisfies Record<UpdateRun["kind"], string>;

/** A run as properties, "" and 0 for what it has not. */
const PARTS = {
  Kind: "s",
  Phase: "s",
  Step: "s",
  Done: "t",
  Total: "t",
  Packages: "as",
  QuestionId: "u",
  Question: "s",
  QuestionKind: "s",
  QuestionPreset: "s",
  Outcome: "s",
  Error: "s",
} as const;
type Part = keyof typeof PARTS;
const parts = Object.keys(PARTS) as Part[];

/** Null for no run since the service began. */
export function runParts(run: UpdateRun | null): Record<Part, DBusValue> {
  return {
    Kind: run?.kind ?? "",
    Phase: run?.phase ?? "",
    Step: run?.step ?? "",
    Done: BigInt(run?.done ?? 0),
    Total: BigInt(run?.total ?? 0),
    Packages: [...(run?.packages ?? [])],
    QuestionId: run?.question?.id ?? 0,
    Question: run?.question?.text ?? "",
    QuestionKind: run?.question?.kind ?? "",
    QuestionPreset: run?.question?.preset ?? "",
    Outcome: run?.outcome ?? "",
    Error: run?.error ?? "",
  };
}

const PHASES: readonly string[] = [
  "preparing",
  "downloading",
  "checking",
  "installing",
  "finishing",
] satisfies UpdatePhase[];
const OUTCOMES: readonly string[] = ["done", "nothing", "cancelled", "failed"];

export function runOf(held: Properties): UpdateRun | null {
  const kind = text(held["Kind"]);
  if (kind !== "update" && kind !== "go-back" && kind !== "install") return null;
  const phase = text(held["Phase"]);
  const outcome = text(held["Outcome"]);
  const id = number(held["QuestionId"]);
  return {
    kind,
    phase: PHASES.includes(phase) ? (phase as UpdatePhase) : "preparing",
    step: text(held["Step"]),
    done: number(held["Done"]),
    total: number(held["Total"]),
    packages: list(held["Packages"]).map(text),
    question: id
      ? {
          id,
          text: text(held["Question"]),
          kind: text(held["QuestionKind"]) === "number" ? "number" : "yes-no",
          preset: text(held["QuestionPreset"]),
        }
      : null,
    outcome: OUTCOMES.includes(outcome) ? (outcome as UpdateRun["outcome"]) : null,
    error: text(held["Error"]),
  };
}

export interface UpdatesService {
  read(): UpdateRun | null;
  /** Each may refuse: `sender` is the caller's name on the bus. */
  start(kind: Exclude<UpdateRun["kind"], "install">, sender: string): Promise<void>;
  /** Installs `names`, and `withUpdate` everything that waits too. */
  install(names: readonly string[], withUpdate: boolean, sender: string): Promise<void>;
  answer(question: number, answer: string, sender: string): Promise<void>;
  cancel(sender: string): Promise<void>;
  output(): string;
}

/** Serves it; `changed` tells who listens. Null when another has the name. */
export async function serveUpdates(
  bus: DBusConnection,
  service: UpdatesService,
): Promise<{ changed(): void; stop(): void } | null> {
  const method = (
    signature: string,
    work: (args: readonly DBusValue[], sender: string) => Promise<void>,
  ) => ({
    in: signature,
    out: "",
    async call(args: readonly DBusValue[], { sender }: { readonly sender?: string }) {
      if (!sender) throw new DBusError(`${UPDATES_ERROR}AccessDenied`, "Nobody asked");
      await work(args, sender);
      return undefined;
    },
  });
  const stop = bus.serve(UPDATES_PATH, [
    {
      name: UPDATES_BUS_NAME,
      methods: {
        Update: method("", (_args, sender) => service.start("update", sender)),
        GoBack: method("", (_args, sender) => service.start("go-back", sender)),
        Install: method("asb", ([names, withUpdate], sender) =>
          service.install(list(names).map(text), withUpdate === true, sender),
        ),
        Answer: method("us", ([question, answer], sender) =>
          service.answer(number(question), text(answer), sender),
        ),
        Cancel: method("", (_args, sender) => service.cancel(sender)),
        Output: { in: "", out: "s", call: () => [service.output()] },
      },
      properties: Object.fromEntries(
        parts.map((part) => [
          part,
          { signature: PARTS[part], read: () => runParts(service.read())[part] },
        ]),
      ),
    },
  ]);
  if (!(await bus.own(UPDATES_BUS_NAME))) {
    stop();
    return null;
  }
  let said = "";
  return {
    changed() {
      const now = runParts(service.read());
      const text = JSON.stringify(now, (_key, value: unknown) =>
        typeof value === "bigint" ? String(value) : value,
      );
      if (text === said) return;
      said = text;
      bus.emit(UPDATES_PATH, PROPERTIES, "PropertiesChanged", {
        signature: "sa{sv}as",
        body: [
          UPDATES_BUS_NAME,
          new Map(
            parts.map((part): [string, DBusValue] => [part, new Variant(PARTS[part], now[part])]),
          ),
          [],
        ],
      });
    },
    stop() {
      stop();
      bus.disown(UPDATES_BUS_NAME);
    },
  };
}

/** The service as the desktop and its window see it. Only what is asked of it
 *  starts it: whether it runs is looked up without. */
export function openUpdatesService(
  bus: DBusConnection,
  changed: (run: UpdateRun | null) => void,
): {
  start(kind: Exclude<UpdateRun["kind"], "install">): Promise<void>;
  install(names: readonly string[], withUpdate: boolean): Promise<void>;
  answer(question: number, answer: string): Promise<void>;
  cancel(): Promise<void>;
  output(): Promise<string>;
  dispose(): void;
} {
  const ask = (member: string, signature = "", body: readonly DBusValue[] = []) =>
    bus.call({
      destination: UPDATES_BUS_NAME,
      path: UPDATES_PATH,
      interface: UPDATES_BUS_NAME,
      member,
      signature,
      body,
      // The user may be typing a password.
      timeout: 0,
    });
  let last: UpdateRun | null = null;
  const hear = (run: UpdateRun | null) => {
    last = run;
    changed(run);
  };
  const readAll = async () => {
    const [all] = await bus.call({
      destination: UPDATES_BUS_NAME,
      path: UPDATES_PATH,
      interface: PROPERTIES,
      member: "GetAll",
      signature: "s",
      body: [UPDATES_BUS_NAME],
    });
    hear(runOf(properties(all)));
  };
  const stops = [
    bus.subscribe(
      { sender: UPDATES_BUS_NAME, path: UPDATES_PATH, interface: PROPERTIES },
      ({ body }) => {
        hear(runOf(properties(body?.[1])));
      },
    ),
    // It ends when it has had nothing to do for a while: its last word stands,
    // unless it was in the middle of one.
    bus.subscribe({ sender: BUS, interface: BUS, member: "NameOwnerChanged" }, ({ body }) => {
      if (body?.[0] === UPDATES_BUS_NAME && !body[2] && last?.outcome === null)
        hear({
          ...last,
          question: null,
          outcome: "lost",
          error:
            "The update service ended in the middle of it. pacman may still be at work: /var/log/pacman.log says what it did.",
        });
    }),
  ];
  bus
    .call({
      destination: BUS,
      path: "/org/freedesktop/DBus",
      interface: BUS,
      member: "NameHasOwner",
      signature: "s",
      body: [UPDATES_BUS_NAME],
    })
    .then(([running]) => (running === true ? readAll() : undefined))
    .catch((error: unknown) => {
      console.warn("[updates] the service could not be read:", String(error));
    });
  return {
    async start(kind) {
      await ask(kind === "update" ? "Update" : "GoBack");
    },
    async install(names, withUpdate) {
      await ask("Install", "asb", [[...names], withUpdate]);
    },
    async answer(question, answer) {
      await ask("Answer", "us", [question, answer]);
    },
    async cancel() {
      await ask("Cancel");
    },
    async output() {
      const [said] = await ask("Output");
      return text(said);
    },
    dispose() {
      for (const stop of stops) stop();
    },
  };
}
