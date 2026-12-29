// Nothing of a native connection is reported before the certificate its other
// end showed is found in the description, whatever order libdatachannel's
// events come in. A library that says what the test tells it stands in for the
// real one (scripts/native/rtc-certificate.test.ts runs that, where it is built).

import { afterAll, expect, mock, test } from "bun:test";
import { connectionPrints, watchedPeerConnection } from "../../connection-prints.ts";

const encoder = new TextEncoder();
const fingerprint = (print: string) => `a=fingerprint:sha-256 ${print}\r\n`;
const A = fingerprint("AA:AA");
const B = fingerprint("BB:BB");
const SHOWN_A = "sha-256 AA:AA";
const [CONNECTION, OWN, THEIRS] = [1, 10, 20];

/** An event as the library queues it: its kind, whose, a number and a text. */
type Happens = readonly [kind: number, id: number, value?: number, text?: string];
const connected: Happens = [3, CONNECTION, 2];
const iceConnected: Happens = [4, CONNECTION, 2];
const own: Happens[] = [
  [8, OWN],
  [11, OWN, 0, "hi"],
];
const theirs: Happens[] = [
  [7, CONNECTION, THEIRS, "x"],
  [8, THEIRS],
  [11, THEIRS, 0, "hi"],
];

const library = { shown: "", remote: "", events: [] as Happens[] };
const texts = new Map<number, string>();
function write(out: Uint8Array, text: string): number {
  const bytes = encoder.encode(`${text}\0`);
  out.set(bytes);
  return bytes.length;
}
function encoded([kind, id, value = 0, text = ""]: Happens): Uint8Array {
  const bytes = encoder.encode(text);
  const event = new Uint8Array(20 + bytes.length);
  const view = new DataView(event.buffer);
  view.setInt32(0, kind, true);
  view.setInt32(4, id, true);
  view.setInt32(8, value, true);
  view.setUint32(12, bytes.length, true);
  event.set(bytes, 20);
  return event;
}
const done = () => 0;
const symbols = {
  yrtc_peer_connection: () => CONNECTION,
  yrtc_data_channel: () => OWN,
  yrtc_log: done,
  yrtc_next_size: () => (library.events[0] ? encoded(library.events[0]).length : 0),
  yrtc_take(out: Uint8Array) {
    const next = library.events.shift();
    if (!next) return 0;
    const event = encoded(next);
    out.set(event);
    return event.length;
  },
  yrtc_shown_certificate: (_: number, out: Uint8Array) => write(out, library.shown),
  rtcSetLocalDescription: done,
  rtcSetRemoteDescription(_: number, sdp: number) {
    library.remote = texts.get(sdp) ?? "";
    return 0;
  },
  rtcAddRemoteCandidate: done,
  rtcGetLocalDescription: (_: number, out: Uint8Array) => write(out, fingerprint("00:11")),
  rtcGetRemoteDescription: (_: number, out: Uint8Array) =>
    library.remote ? write(out, library.remote) : -3,
  rtcGetLocalDescriptionType: (_: number, out: Uint8Array) => write(out, "offer"),
  rtcGetRemoteDescriptionType: (_: number, out: Uint8Array) =>
    library.remote ? write(out, "answer") : -3,
  rtcCreateOffer: done,
  rtcClosePeerConnection: done,
  rtcDeletePeerConnection: done,
  rtcSendMessage: done,
  rtcClose: done,
  rtcDelete: done,
  rtcIsOpen: () => true,
  rtcGetBufferedAmount: done,
  rtcSetBufferedAmountLowThreshold: done,
};
await mock.module("bun:ffi", () => ({
  dlopen: () => ({ symbols }),
  ptr(bytes: Uint8Array) {
    texts.set(texts.size + 1, new TextDecoder().decode(bytes).slice(0, -1));
    return texts.size;
  },
}));
const { nativePeerConnectionClass } = await import("./peer-connection.ts");
afterAll(() => {
  mock.restore();
});

/** What a program hears of a connection to which `steps` happen. */
async function heardOf(options: {
  shown: string;
  answer?: string;
  steps: readonly (Happens | (() => void))[];
  closesOnFailure?: boolean;
}): Promise<{ heard: string[]; proven: boolean }> {
  Object.assign(library, { shown: options.shown, remote: "", events: [] });
  const connection = new (watchedPeerConnection(nativePeerConnectionClass("library")))();
  const heard: string[] = [];
  const listen = (channel: RTCDataChannel, whose: string) => {
    channel.onopen = () => heard.push(`${whose} open`);
    channel.onmessage = ({ data }) => heard.push(`${whose} says ${String(data)}`);
  };
  connection.onconnectionstatechange = () => {
    heard.push(connection.connectionState);
    if (options.closesOnFailure && connection.connectionState === "failed") connection.close();
  };
  connection.ondatachannel = ({ channel }) => {
    heard.push("their channel");
    listen(channel, "their channel");
  };
  listen(connection.createDataChannel("data"), "own channel");
  await connection.setLocalDescription();
  if (options.answer !== undefined)
    await connection.setRemoteDescription({ type: "answer", sdp: options.answer });
  const delivered = async () => {
    for (let tries = 0; library.events.length && tries < 500; tries++) await Bun.sleep(1);
    await Bun.sleep(1);
  };
  for (const step of options.steps) {
    if (typeof step === "function") {
      await delivered();
      step();
    } else library.events.push(step);
  }
  await delivered();
  const proven = !!(await connectionPrints(connection));
  connection.close();
  return { heard, proven };
}

test("the certificate the description names lets everything through", async () => {
  const { heard, proven } = await heardOf({
    shown: SHOWN_A,
    answer: A,
    steps: [iceConnected, connected, ...own, ...theirs],
  });
  expect(heard).toEqual([
    "connected",
    "own channel open",
    "own channel says hi",
    "their channel",
    "their channel open",
    "their channel says hi",
  ]);
  expect(proven).toBe(true);
});

const early: Happens[] = [
  [11, OWN, 0, "early"],
  [11, THEIRS, 0, "early"],
];
const refused: Record<string, Parameters<typeof heardOf>[0]> = {
  "none is shown": { shown: "", answer: A, steps: [iceConnected, connected, ...own, ...theirs] },
  "none is shown, and channels come before the state": {
    shown: "",
    answer: A,
    steps: [...own, ...theirs, connected],
  },
  "none is shown, and their channel comes first": {
    shown: "",
    answer: A,
    steps: [...theirs, ...own, connected],
  },
  "none is shown, and messages come before a channel": {
    shown: "",
    answer: A,
    steps: [...early, ...own, ...theirs, connected],
  },
  "none is shown, and there is no answer yet": {
    shown: "",
    steps: [...own, ...theirs, connected],
  },
  "one is shown, and there is no answer yet": {
    shown: SHOWN_A,
    steps: [...own, ...theirs, connected],
  },
  "another one is shown": {
    shown: "sha-256 BB:BB",
    answer: A,
    steps: [connected, ...own, ...theirs],
  },
  "the description has changed by then": {
    shown: SHOWN_A,
    answer: A,
    steps: [() => (library.remote = B), connected, ...own, ...theirs],
  },
  "one is shown only after the refusal": {
    shown: "",
    answer: A,
    steps: [connected, () => (library.shown = SHOWN_A), ...own, ...theirs, connected],
  },
  "none is shown, and the program closes at the failure": {
    shown: "",
    answer: A,
    steps: [connected, ...own, ...theirs],
    closesOnFailure: true,
  },
};
for (const [when, options] of Object.entries(refused))
  test(`the connection fails, and nothing of it is heard, when ${when}`, async () => {
    const { heard, proven } = await heardOf(options);
    expect(heard[0]).toBe("failed");
    expect(heard.filter((what) => what !== "failed" && what !== "closed")).toEqual([]);
    expect(proven).toBe(false);
  });

test("a description that changes later ends the proof", async () => {
  const { heard, proven } = await heardOf({
    shown: SHOWN_A,
    answer: A,
    steps: [connected, ...own, () => (library.remote = B)],
  });
  expect(heard).toContain("own channel open");
  expect(proven).toBe(false);
});
