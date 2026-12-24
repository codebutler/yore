// What the Chooser says and draws for each thing: no widget, so tests read it.
import type {
  NearbyKind,
  NearbyKindId,
  NearbyOffer,
  NearbyQuestion,
  NearbyThing,
} from "../../../../sdk/system/nearby.ts";
import type { IconName } from "../../../../sdk/gui/toolkit.ts";

export const KINDS: Readonly<
  Record<NearbyKindId, { readonly label: string; readonly icon: IconName }>
> = {
  wifi: { label: "Wi-Fi", icon: "px-wifi" },
  sound: { label: "Headphones & Speakers", icon: "px-headphone" },
  input: { label: "Keyboards & Mice", icon: "px-keyboard" },
  printer: { label: "Printers", icon: "px-printer" },
  computer: { label: "Computers", icon: "px-computer" },
};
export const isKind = (id: string): id is NearbyKindId => Object.hasOwn(KINDS, id);

export const radioName = (kind: NearbyKindId) => (kind === "wifi" ? "Wi-Fi" : "Bluetooth");

const LOOKS: Readonly<Record<NearbyThing["what"], readonly [IconName, string]>> = {
  network: ["px-wifi", "Network"],
  printer: ["px-printer", "Printer"],
  computer: ["px-computer", "Yore"],
  server: ["px-server", "Server"],
  headphones: ["px-headphone", "Headphones"],
  speaker: ["px-speaker", "Speaker"],
  speakers: ["px-speaker", "Speakers"],
  screen: ["px-monitor", "Screen"],
  keyboard: ["px-keyboard", "Keyboard"],
  mouse: ["px-mouse", "Mouse"],
  touchpad: ["px-mouse", "Touchpad"],
  gamepad: ["px-gamepad", "Game controller"],
  tablet: ["px-edit", "Tablet"],
  other: ["px-speaker", "Other"],
};
/** A network with a password has a lock. */
export const iconOf = ({ what, secure }: NearbyThing): IconName =>
  secure ? "px-lock" : LOOKS[what][0];

/** Whether it is the one the computer uses. */
export const isUsed = (kind: NearbyKindId, { inUse, state }: NearbyThing) =>
  kind === "sound" || kind === "printer" ? inUse : state === "connected";

const WAITS: Readonly<Record<NearbyQuestion["kind"], string>> = {
  password: "Needs a password",
  "type-there": "Needs a code",
  "same-code": "Needs a code",
  code: "Needs a code",
  "also-types": "Needs an answer",
};
const sentence = (text: string) => text.replace(/\.$/, "");

function printerStatus({ state, trouble }: NearbyThing): string {
  if (state === "refused") return "Did not answer";
  if (state === "joining") return "Connecting…";
  if (state === "out-of-reach") return "Not connected";
  if (trouble !== null) return sentence(trouble);
  return state === "new" ? "New" : "Ready";
}

/** Where a thing stands. */
export function statusOf(kind: NearbyKindId, thing: NearbyThing): string {
  const { state, question, trouble, known, secure } = thing;
  if (kind === "printer") return printerStatus(thing);
  if (kind === "computer") return trouble ?? (known ? "Known" : "New");
  if (state === "refused")
    return question?.kind === "password" ? "Wrong password" : "Did not connect";
  if (question) return WAITS[question.kind];
  if (state === "connected") return "Connected";
  if (state === "joining" || state === "pairing") return "Connecting…";
  if (state === "out-of-reach") return "Out of range";
  if (kind === "wifi") return known ? "Saved" : secure ? "Secured" : "Open";
  return known ? "Not connected" : "New";
}

/** What a thing is. */
export const kindOf = ({ what, about, alsoTypes }: NearbyThing) =>
  what === "server" ? about : LOOKS[what][1] + (alsoTypes ? ", keyboard" : "");

/** A picture that says one more thing of it, and its words. */
export interface Sign {
  readonly icon: IconName;
  readonly says: string;
  readonly warns?: boolean;
}

/** At the end of a row: a network's signal; whether a computer is one the user
 *  knows, is not the one its name says, or cannot be used. */
export function signOf(kind: NearbyKindId, thing: NearbyThing): Sign | null {
  if (kind === "wifi" && thing.signal !== null) return signalSign(thing.signal);
  if (kind !== "computer") return null;
  if (thing.trouble !== null)
    return offersOf(thing).length
      ? { icon: "px-warning-diamond", says: thing.trouble, warns: true }
      : { icon: "px-cancel", says: thing.trouble };
  return thing.known ? { icon: "px-check", says: "Known" } : null;
}

/** What a computer offers, by its button, in the order they stand. */
export const OFFERS: Readonly<Record<NearbyOffer, string>> = {
  web: "Web Site",
  shell: "Shell",
  screen: "Screen",
  files: "Files",
};
export const OFFER_IDS = Object.keys(OFFERS) as readonly NearbyOffer[];
export const offersOf = ({ offers }: NearbyThing): readonly NearbyOffer[] =>
  OFFER_IDS.filter((offer) => offers[offer] !== undefined);

/** What a double-click or Return opens: a computer's files. The rest has its
 *  button, and so have the files of one that is not the one its name says:
 *  anybody can call their computer what they like. */
export const firstOf = ({ offers, trouble }: NearbyThing): NearbyOffer | null =>
  offers.files === undefined || trouble !== null ? null : "files";

/** What connecting it, letting it go and forgetting it are called. */
export function verbsOf(kind: NearbyKindId, thing: NearbyThing | null) {
  if (kind === "printer")
    return {
      connect: !thing || thing.state === "new" ? "Add" : "Make Default",
      disconnect: "",
      forget: "Remove",
    };
  return {
    connect: kind === "wifi" ? "Join" : kind === "sound" ? "Use" : "Connect",
    disconnect: "Disconnect",
    forget: "Forget",
  };
}

/** What stands in the list while nothing is in it. */
export function nothingOf(kind: NearbyKind | null): string {
  if (!kind) return "No Wi-Fi, Bluetooth or printers";
  const { id, radio, why, isOff } = kind;
  if (radio && !radio.on) return `${radioName(id)} is off`;
  if (why !== null) return why;
  if (id === "printer") return isOff ? "Printing is off" : "Looking for printers…";
  if (id === "computer") return isOff ? "No computers" : "Looking for computers…";
  return id === "wifi" ? "Looking for networks…" : "Looking for devices…";
}

/** What is switched on from here where it is off. */
export function switchOnOf(kind: NearbyKindId) {
  return kind === "computer"
    ? {
        verb: "Connect to YoreNet…",
        title: "YoreNet",
        ask: "Connect to YoreNet?\nOthers on it will see this computer's name.",
        yes: "Connect",
      }
    : {
        // What finds printers (Avahi) also says that this computer is there.
        verb: "Turn On Printing…",
        title: "Printing",
        ask: "Turn on printing?\nOthers on this network will see this computer's name.",
        yes: "Turn On",
      };
}

/** A signal's strength (0 to 100). */
export const signalSign = (signal: number): Sign =>
  signal >= 60
    ? { icon: "px-cellular-signal-3", says: "Strong" }
    : signal >= 30
      ? { icon: "px-cellular-signal-2", says: "Fair" }
      : { icon: "px-cellular-signal-0", says: "Weak" };
const batterySign = (level: number): Sign => ({
  icon:
    level > 70
      ? "px-battery-full"
      : level > 30
        ? "px-battery-medium"
        : level > 10
          ? "px-battery-low"
          : "px-battery",
  says: `${String(level)}%`,
});

/** The first of a computer's key, which it cannot choose as it does its name. */
const keyOf = (id: string) => (id.slice(0, 16).match(/.{1,4}/g) ?? []).join(" ");

/** All there is to say of a thing. */
export function propertiesOf(
  kind: NearbyKindId,
  thing: NearbyThing,
): readonly (readonly [label: string, value: string | Sign])[] {
  const { id, what, about, secure, signal, battery, wired, builtIn } = thing;
  const isBluetooth = !wired && (kind === "sound" || kind === "input");
  const status = statusOf(kind, thing);
  const rows: readonly (readonly [string, string | Sign | null])[] = [
    ["Kind", kind === "wifi" ? null : kind === "printer" ? about : kindOf(thing)],
    ["Status", what === "server" ? null : status],
    ["Security", kind === "wifi" ? (secure ? "Password" : "None") : null],
    ["Connection", isBluetooth ? "Bluetooth" : wired ? (builtIn ? "Built in" : "Cable") : null],
    ["Address", isBluetooth || what === "server" ? id : null],
    ["Key", what === "computer" ? keyOf(id) : null],
    [
      "Offers",
      kind === "computer"
        ? offersOf(thing)
            .map((offer) => OFFERS[offer])
            .join(", ")
        : null,
    ],
    ["Battery", battery === null ? null : batterySign(battery)],
    ["Signal", signal === null ? null : signalSign(signal)],
  ];
  return rows.flatMap(([label, value]) => (value ? [[label, value] as const] : []));
}
