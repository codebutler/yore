// Which relays answer. A socket that says it is open does not say that: with
// the cable pulled, or a computer back from sleep, it stays "open" for minutes.
// So one that has been quiet for a while is asked something small, and counts
// only while its answers come.
import type { RelaySocket } from "./relay-observer.ts";

type AskedSocket = RelaySocket & Pick<WebSocket, "send">;

/** How often the sockets are looked at (Trystero makes new ones by itself). */
const LOOK_MS = 5000;
/** A relay that said something this recently is not asked. */
const QUIET_MS = 25_000;
/** How long it may take to answer. */
const PATIENCE_MS = 10_000;

const OPEN = 1;
const ASK = "yore-here";
/** A subscription of the kind every room makes, to a topic nobody uses: a
 *  relay that serves rooms ends its stored events with EOSE. One it refuses
 *  would be a refusal of the rooms' own, on this same socket. */
const question = () =>
  JSON.stringify([
    "REQ",
    ASK,
    { kinds: [20_000], since: Math.floor(Date.now() / 1000), "#x": [ASK] },
  ]);
const THANKS = JSON.stringify(["CLOSE", ASK]);

interface Watched {
  readonly socket: AskedSocket;
  heard: number;
  /** When it was asked what it has not answered yet. */
  asked: number | null;
  answers: boolean;
  stop(): void;
}

export interface RelayAnswers {
  /** Watches the relays until `stop`. */
  start(): void;
  stop(): void;
  /** How many answer. */
  count(): number;
}

export function createRelayAnswers(options: {
  readonly sockets: () => Record<string, AskedSocket>;
  /** The count changed. */
  readonly changed: () => void;
  readonly now?: () => number;
}): RelayAnswers {
  const now = options.now ?? (() => performance.now());
  const watched = new Map<string, Watched>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let told = 0;

  const count = () => {
    let answering = 0;
    for (const each of watched.values()) if (each.answers) answering++;
    return answering;
  };
  const tell = () => {
    const next = count();
    if (next === told) return;
    told = next;
    options.changed();
  };

  function ask(each: Watched) {
    each.asked = now();
    try {
      each.socket.send(question());
    } catch {
      each.answers = false;
    }
  }

  function watch(url: string, socket: AskedSocket) {
    const each: Watched = {
      socket,
      heard: now(),
      asked: null,
      answers: false,
      stop() {
        socket.removeEventListener("message", onMessage);
        socket.removeEventListener("open", onOpen);
        socket.removeEventListener("close", onClose);
      },
    };
    const onMessage = (event: Event) => {
      each.heard = now();
      each.asked = null;
      each.answers = true;
      const said: unknown = (event as MessageEvent).data;
      if (typeof said === "string" && said.startsWith(`["EOSE","${ASK}"`)) socket.send(THANKS);
      tell();
    };
    // To open is an answer too; the next has to come soon.
    const onOpen = () => {
      each.heard = now();
      each.answers = true;
      ask(each);
      tell();
    };
    const onClose = () => {
      each.asked = null;
      each.answers = false;
      tell();
    };
    socket.addEventListener("message", onMessage);
    socket.addEventListener("open", onOpen);
    socket.addEventListener("close", onClose);
    watched.set(url, each);
    if (socket.readyState !== OPEN) return;
    each.answers = true;
    ask(each);
  }

  function look() {
    const sockets = options.sockets();
    for (const [url, each] of watched)
      if (sockets[url] !== each.socket) {
        each.stop();
        watched.delete(url);
      }
    for (const [url, socket] of Object.entries(sockets)) {
      const each = watched.get(url);
      if (!each) watch(url, socket);
      else if (socket.readyState !== OPEN) each.answers = false;
      else if (each.asked === null) {
        if (now() - each.heard >= QUIET_MS) ask(each);
      } else if (now() - each.asked >= PATIENCE_MS) {
        each.answers = false;
        ask(each);
      }
    }
    tell();
  }

  return {
    start() {
      timer ??= setInterval(look, LOOK_MS);
      look();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
      for (const each of watched.values()) each.stop();
      watched.clear();
      told = 0;
    },
    count,
  };
}
