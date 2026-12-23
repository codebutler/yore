// What the Chooser says and draws for each thing: no widget, so tests read it.
import { plainName } from "../../../../sdk/std/plain-name.ts";
import type {
  NearbyKind,
  NearbyKindId,
  NearbyOffer,
  NearbyQuestion,
  NearbyThing,
} from "../../../../sdk/system/nearby.ts";
import type { IconName } from "../../../../sdk/gui/toolkit.ts";

export const KINDS: Readonly<
  Record<NearbyKindId, { readonly label: string; readonly icon: IconName; readonly ask: string }>
> = {
  wifi: { label: "Wi-Fi", icon: "px-wifi", ask: "Choose a network:" },
  sound: {
    label: "Headphones & Speakers",
    icon: "px-headphone",
    ask: "Choose headphones or speakers:",
  },
  input: { label: "Keyboards & Mice", icon: "px-keyboard", ask: "Choose a keyboard or a mouse:" },
  printer: { label: "Printers", icon: "px-printer", ask: "Choose a printer:" },
  computer: { label: "Computers", icon: "px-computer", ask: "Choose a computer:" },
};
export const isKind = (id: string): id is NearbyKindId => Object.hasOwn(KINDS, id);

export const radioName = (kind: NearbyKindId) => (kind === "wifi" ? "Wi-Fi" : "Bluetooth");

const ICONS: Readonly<Record<NearbyThing["what"], IconName>> = {
  network: "px-wifi",
  printer: "px-printer",
  computer: "px-computer",
  server: "px-server",
  headphones: "px-headphone",
  speaker: "px-speaker",
  speakers: "px-speaker",
  screen: "px-monitor",
  keyboard: "px-keyboard",
  mouse: "px-mouse",
  touchpad: "px-mouse",
  gamepad: "px-gamepad",
  tablet: "px-edit",
  other: "px-speaker",
};
export const iconOf = ({ what }: NearbyThing): IconName => ICONS[what];

/** Before a row: whether it is the one in use, or wants a password. */
export function markOf(kind: NearbyKindId, thing: NearbyThing): IconName {
  if (kind === "sound" || kind === "printer" ? thing.inUse : thing.state === "connected")
    return "px-check";
  if (kind === "wifi" && thing.secure) return "px-lock";
  return iconOf(thing);
}

const WAITS: Readonly<Record<NearbyQuestion["kind"], string>> = {
  password: "Needs a password",
  "type-there": "Waiting for its code",
  "same-code": "Compare the codes",
  code: "Needs a code",
  "also-types": "Can also type",
};

function printerState({ state, inUse, trouble }: NearbyThing): string {
  if (state === "refused") return "Did not answer";
  if (state === "joining") return "Asking it…";
  if (state === "out-of-reach") return inUse ? "Default, not there" : "Not there";
  if (state === "new") return trouble === null ? "New" : "Needs a driver";
  if (trouble !== null) return "Needs you";
  return inUse ? "Default" : "Ready";
}

/** What a computer offers, by its button, in the order they stand. */
export const OFFERS: Readonly<Record<NearbyOffer, string>> = {
  files: "Files",
  web: "Web Site",
  screen: "Screen",
  shell: "Shell",
};
export const offersOf = ({ offers }: NearbyThing): readonly (readonly [NearbyOffer, string])[] =>
  (Object.keys(OFFERS) as NearbyOffer[]).flatMap((offer) => {
    const where = offers[offer];
    return where === undefined ? [] : [[offer, where] as const];
  });

/** What a double-click or Return opens: a computer's files. The rest has its
 *  button, and so have the files of one that is not the one its name says:
 *  anybody can call their computer what they like. */
export const firstOf = ({ offers, trouble }: NearbyThing): readonly [NearbyOffer, string] | null =>
  offers.files === undefined || trouble !== null ? null : ["files", offers.files];

/** Its name in the list, short enough to leave a computer's key its place. */
export const labelOf = ({ what, label }: NearbyThing) =>
  what === "computer" ? plainName(label, 24) : label;

/** The start of a computer's key, which it cannot choose as it does its name. */
const keyOf = ({ what, id }: NearbyThing) => (what === "computer" ? `${id.slice(0, 12)}… · ` : "");

function stateOf(kind: NearbyKindId, thing: NearbyThing): string {
  if (kind === "printer") return printerState(thing);
  if (kind === "computer") return keyOf(thing) + (thing.trouble ?? thing.about);
  const { state, question } = thing;
  if (state === "refused")
    return question?.kind === "password" ? "Wrong password" : "Did not connect";
  if (question) return WAITS[question.kind];
  if (state === "connected") {
    if (kind === "sound" && thing.inUse) return "In use";
    return thing.builtIn ? "Built in" : thing.wired ? "Plugged in" : "Connected";
  }
  if (state === "joining") return kind === "wifi" ? "Joining…" : "Connecting…";
  if (state === "used-before") return "Used before";
  if (state === "out-of-reach") return "Out of reach";
  if (state === "needs-password") return "Needs a password";
  return kind === "wifi" ? "Open to anyone" : "New";
}

/** The words at the end of a row. */
export function detailOf(kind: NearbyKindId, thing: NearbyThing): string {
  const says = stateOf(kind, thing);
  return thing.alsoTypes && thing.question?.kind !== "also-types" ? `${says}, can also type` : says;
}

/** What connecting it, letting it go and forgetting it are called. */
export function verbsOf(kind: NearbyKindId, thing: NearbyThing | null) {
  if (kind === "wifi") return { connect: "Join", disconnect: "Leave", forget: "Forget" };
  if (kind === "printer")
    return {
      connect: thing?.state === "new" ? "Add" : "Make Default",
      disconnect: "",
      forget: "Remove",
    };
  return {
    connect: thing?.state === "connected" ? "Play Through It" : "Connect",
    disconnect: "Disconnect",
    forget: "Forget",
  };
}

/** What stands where the list would, while nothing is in it. */
export function nothingOf({ id, radio, why, isOff }: NearbyKind): readonly [string, string] {
  if (id === "printer" && isOff)
    return [
      "Printing is switched off.",
      "CUPS prints and Avahi finds printers. Both are installed, and do not run on this computer.",
    ];
  if (id === "computer")
    return isOff
      ? [
          "No computer is found on this network.",
          "Those with Yore, here or far away, are found over YoreNet, which is not connected.",
        ]
      : [
          "No other computer is found yet.",
          "Those with Yore, and those of this network that share folders, turn up here by themselves.",
        ];
  if (id === "printer")
    return [
      why === null ? "No printer is there yet." : "Printers cannot be looked for.",
      why ?? "Switch it on. One on this network or on a cable turns up by itself.",
    ];
  const name = radioName(id);
  if (radio && !radio.on)
    return [
      `${name} is off.`,
      `Tick Use ${name} to look for ${id === "wifi" ? "networks" : "devices"}.`,
    ];
  return id === "wifi"
    ? ["No network is in reach yet.", "Those in reach turn up here by themselves."]
    : ["Nothing is in reach yet.", "Switch it on, and hold its button until the light blinks."];
}

/** What is switched on from here where it is off. */
export function switchOnOf(kind: NearbyKindId): { readonly verb: string; readonly note: string } {
  return kind === "computer"
    ? {
        verb: "Connect to YoreNet",
        note: "Everybody on YoreNet then sees this computer's name.",
      }
    : {
        // What finds printers (Avahi) also says that this computer is there.
        verb: "Switch On Printing…",
        note: "Other computers on this network then see this one's name.",
      };
}

/** The line at the bottom: what the picked thing waits for, else how the
 *  search goes. */
export function statusOf(kind: NearbyKind, picked: NearbyThing | null): string {
  if (kind.id === "computer") {
    if (kind.isOff) return kind.why ?? "YoreNet is not connected";
    return `Looking for computers… ${String(kind.things.length)} found`;
  }
  if (kind.isOff) return "Printing is switched off";
  if (kind.why !== null) return kind.why;
  if (kind.id === "printer") {
    const found = kind.things.filter((each) => each.state === "new").length;
    return `Looking for printers… ${String(found)} new`;
  }
  const asks = kind.things.find((each) => each.question);
  const about = picked?.question || picked?.state === "joining" ? picked : (asks ?? picked);
  if (about) {
    const { label, question, state } = about;
    if (state === "refused")
      return question ? `${label} did not let you in` : `${label} did not connect`;
    if (question?.kind === "password") return `${label} needs a password`;
    if (question?.kind === "type-there") return `Waiting for the code on ${label}`;
    if (question) return `${label} asks you something`;
    if (state === "joining")
      return kind.id === "wifi" ? `Joining ${label}…` : `Connecting ${label}…`;
  }
  const name = radioName(kind.id);
  if (kind.radio && !kind.radio.on) return `${name} is off`;
  const found = kind.things.filter((each) => !each.wired && each.signal !== null).length;
  if (!kind.radio) return "";
  return `Looking for ${kind.id === "wifi" ? "networks" : "devices"}… ${String(found)} found`;
}

/** A signal's strength (0 to 100), drawn and said. */
export const signalLook = (signal: number): readonly [IconName, string] =>
  signal >= 60
    ? ["px-cellular-signal-3", "Strong signal"]
    : signal >= 30
      ? ["px-cellular-signal-2", "Fair signal"]
      : ["px-cellular-signal-0", "Weak signal"];
export const batteryIcon = (level: number): IconName =>
  level > 70
    ? "px-battery-full"
    : level > 30
      ? "px-battery-medium"
      : level > 10
        ? "px-battery-low"
        : "px-battery";
