// The native host's RTCPeerConnection and RTCDataChannel: the browser's
// WebRTC data-channel API over libdatachannel (libyore-rtc.dylib, built by
// scripts/native/build-rtc.mjs from the commits vendor/libdatachannel pins).
//
// It implements the part of the W3C API a data-channel peer uses — what
// Trystero calls (perfect negotiation: setLocalDescription() with no
// description, rollback, trickled candidates, one ordered reliable channel)
// and what the network probe calls. Media (tracks, transceivers), getStats
// and restartIce are absent, so a caller that feature-tests for them takes
// its fallback. Events are real `Event`s on an `EventTarget`, with the
// `on<event>` properties a browser has.
//
// The other end has to show the certificate its description names, as a
// browser asks. libdatachannel refuses another one, and lets an end in that
// shows none; so nothing of a connection is reported, no open channel and no
// message, before the certificate it was shown (yore-native's rtc_shown.cpp)
// is found in the description. A connection without it fails and is closed.
//
// libdatachannel reports from its own threads; yore-native's rtc.rs queues what it
// says, and one poller on this thread drains the queue while any connection
// is alive. The `yore.rtc.debug` setting ("1") traces every call and event
// as `[native-rtc]` lines.

import { descriptionPrints } from "../../connection-prints.ts";
import { flagLog } from "../../perf-debug.ts";
import { readPersistentValue } from "../../renderer/persistent-storage.ts";
// @ts-expect-error -- bun:ffi is provided only by the pinned native runtime.
import { dlopen as runtimeDlopen, ptr as runtimePtr } from "bun:ffi";
import { promiseFrom } from "../../../std/promise.ts";

const definitions = {
  yrtc_peer_connection: { args: ["buffer", "i32"], returns: "i32" },
  yrtc_data_channel: { args: ["i32", "buffer"], returns: "i32" },
  yrtc_next_size: { args: [], returns: "i32" },
  yrtc_take: { args: ["buffer", "i32"], returns: "i32" },
  yrtc_shown_certificate: { args: ["i32", "buffer", "i32"], returns: "i32" },
  yrtc_log: { args: ["i32"], returns: "void" },
  // Optional strings are pointers, so they may be null.
  rtcSetLocalDescription: { args: ["i32", "ptr"], returns: "i32" },
  rtcSetRemoteDescription: { args: ["i32", "ptr", "buffer"], returns: "i32" },
  rtcAddRemoteCandidate: { args: ["i32", "buffer", "ptr"], returns: "i32" },
  rtcGetLocalDescription: { args: ["i32", "buffer", "i32"], returns: "i32" },
  rtcGetRemoteDescription: { args: ["i32", "buffer", "i32"], returns: "i32" },
  rtcGetLocalDescriptionType: { args: ["i32", "buffer", "i32"], returns: "i32" },
  rtcGetRemoteDescriptionType: { args: ["i32", "buffer", "i32"], returns: "i32" },
  rtcCreateOffer: { args: ["i32", "buffer", "i32"], returns: "i32" },
  rtcClosePeerConnection: { args: ["i32"], returns: "i32" },
  rtcDeletePeerConnection: { args: ["i32"], returns: "i32" },
  rtcSendMessage: { args: ["i32", "buffer", "i32"], returns: "i32" },
  rtcClose: { args: ["i32"], returns: "i32" },
  rtcDelete: { args: ["i32"], returns: "i32" },
  rtcIsOpen: { args: ["i32"], returns: "bool" },
  rtcGetBufferedAmount: { args: ["i32"], returns: "i32" },
  rtcSetBufferedAmountLowThreshold: { args: ["i32", "i32"], returns: "i32" },
} as const;

/** An optional C string: a pointer, or null. */
type Bytes = number | null;
const pointer: (bytes: Uint8Array) => number = runtimePtr;
// Bun FFI symbol functions have no JavaScript receiver.
interface Rtc {
  yrtc_peer_connection(this: void, servers: Uint8Array, maxMessageSize: number): number;
  yrtc_data_channel(this: void, pc: number, label: Uint8Array): number;
  yrtc_next_size(this: void): number;
  yrtc_take(this: void, out: Uint8Array, capacity: number): number;
  yrtc_shown_certificate(this: void, pc: number, out: Uint8Array, size: number): number;
  yrtc_log(this: void, level: number): void;
  rtcSetLocalDescription(this: void, pc: number, type: Bytes): number;
  rtcSetRemoteDescription(this: void, pc: number, sdp: Bytes, type: Uint8Array): number;
  rtcAddRemoteCandidate(this: void, pc: number, candidate: Uint8Array, mid: Bytes): number;
  rtcGetLocalDescription(this: void, pc: number, out: Uint8Array, size: number): number;
  rtcGetRemoteDescription(this: void, pc: number, out: Uint8Array, size: number): number;
  rtcGetLocalDescriptionType(this: void, pc: number, out: Uint8Array, size: number): number;
  rtcGetRemoteDescriptionType(this: void, pc: number, out: Uint8Array, size: number): number;
  rtcCreateOffer(this: void, pc: number, out: Uint8Array, size: number): number;
  rtcClosePeerConnection(this: void, pc: number): number;
  rtcDeletePeerConnection(this: void, pc: number): number;
  rtcSendMessage(this: void, dc: number, data: Uint8Array, size: number): number;
  rtcClose(this: void, dc: number): number;
  rtcDelete(this: void, dc: number): number;
  rtcIsOpen(this: void, dc: number): boolean;
  rtcGetBufferedAmount(this: void, dc: number): number;
  rtcSetBufferedAmountLowThreshold(this: void, dc: number, amount: number): number;
}
const open: (path: string, definitions: object) => { symbols: Rtc } = runtimeDlopen;

const Kind = {
  LocalDescription: 1,
  LocalCandidate: 2,
  State: 3,
  IceState: 4,
  GatheringState: 5,
  SignalingState: 6,
  DataChannel: 7,
  Open: 8,
  Closed: 9,
  Error: 10,
  Message: 11,
  BufferedLow: 12,
} as const;
const KIND_NAMES: Readonly<Record<number, string | undefined>> = Object.fromEntries(
  Object.entries(Kind).map(([name, value]): [number, string] => [value, name]),
);

const CONNECTION_STATES = [
  "new",
  "connecting",
  "connected",
  "disconnected",
  "failed",
  "closed",
] as const satisfies readonly RTCPeerConnectionState[];
const ICE_STATES = [
  "new",
  "checking",
  "connected",
  "completed",
  "failed",
  "disconnected",
  "closed",
] as const satisfies readonly RTCIceConnectionState[];
const GATHERING_STATES = [
  "new",
  "gathering",
  "complete",
] as const satisfies readonly RTCIceGatheringState[];

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const cString = (text: string) => encoder.encode(`${text}\0`);
/** `yore.rtc.debug` = "1" in the profile's settings (localStorage in a
 *  browser) traces every call and event as `[native-rtc]` lines. */
const RTC_DEBUG = "yore.rtc.debug";
const debug = () => readPersistentValue(RTC_DEBUG) === "1";
const dbg = (...values: unknown[]) => {
  flagLog(RTC_DEBUG, "native-rtc", ...values);
};

/** An event carrying the fields a browser's RTC event has. */
function rtcEvent<T extends object>(type: string, fields: T): Event & T {
  return Object.assign(new Event(type), fields);
}

/** `turn:user:pass@host:port?transport=tcp`, libdatachannel's server form. */
export function iceServerUrls(servers: readonly RTCIceServer[] = []): string[] {
  const result: string[] = [];
  for (const server of servers)
    for (const url of Array.isArray(server.urls) ? server.urls : [server.urls]) {
      const match = /^(stuns?|turns?):(?:\/\/)?(.*)$/i.exec(url);
      if (!match) continue;
      const schemeCapture = match[1];
      if (!schemeCapture) continue;
      const scheme = schemeCapture.toLowerCase();
      const credentials =
        scheme.startsWith("turn") && server.username !== undefined
          ? `${encodeURIComponent(server.username)}:${encodeURIComponent(server.credential ?? "")}@`
          : "";
      result.push(`${scheme}:${credentials}${String(match[2])}`);
    }
  return result;
}

/** One loaded library and the connections and channels it reports on. */
class RtcLibrary {
  readonly rtc: Rtc;
  readonly peers = new Map<number, NativePeerConnection>();
  readonly channels = new Map<number, NativeDataChannel>();
  #buffer = new Uint8Array(64 * 1024);
  #timer: ReturnType<typeof setInterval> | null = null;

  constructor(path: string) {
    this.rtc = open(path, definitions).symbols;
    if (debug()) this.rtc.yrtc_log(4);
  }

  /** Reads a string the library writes into a buffer of our size. */
  read(fill: (out: Uint8Array, size: number) => number): string | null {
    let out = new Uint8Array(4096);
    for (;;) {
      const written = fill(out, out.length);
      if (written >= 0) return decoder.decode(out.subarray(0, Math.max(0, written - 1)));
      // libdatachannel reports a short buffer as RTC_ERR_TOO_SMALL (-4).
      if (written !== -4 || out.length >= 1 << 22) return null;
      out = new Uint8Array(out.length * 4);
    }
  }

  watch(): void {
    this.#timer ??= setInterval(() => {
      this.drain();
    }, 5);
  }

  /** Delivers every queued event, in order, on this thread. */
  drain(): void {
    for (;;) {
      const size = this.rtc.yrtc_next_size();
      if (size <= 0) break;
      if (size > this.#buffer.length) this.#buffer = new Uint8Array(size * 2);
      const taken = this.rtc.yrtc_take(this.#buffer, this.#buffer.length);
      if (taken <= 0) break;
      const view = new DataView(this.#buffer.buffer, 0, taken);
      const kind = view.getInt32(0, true);
      const id = view.getInt32(4, true);
      const arg = view.getInt32(8, true);
      const lengthA = view.getUint32(12, true);
      const lengthB = view.getUint32(16, true);
      const a = this.#buffer.slice(20, 20 + lengthA);
      const b = this.#buffer.slice(20 + lengthA, 20 + lengthA + lengthB);
      try {
        this.#deliver(kind, id, arg, a, b);
      } catch (error) {
        // A handler's failure is the handler's: report it, keep delivering.
        queueMicrotask(() => {
          throw error;
        });
      }
    }
    if (!this.peers.size && !this.channels.size && this.#timer) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }

  #deliver(kind: number, id: number, arg: number, a: Uint8Array, b: Uint8Array): void {
    if (kind >= Kind.Open) {
      const channel = this.channels.get(id);
      dbg("channel", id, KIND_NAMES[kind], arg);
      if (!channel) return;
      if (kind === Kind.Open) {
        if (channel.vouched()) channel.opened();
      } else if (kind === Kind.Closed) channel.closed();
      else if (kind === Kind.Error) channel.failed(decoder.decode(a));
      else if (kind === Kind.Message) channel.received(a, arg === 1);
      else if (kind === Kind.BufferedLow) channel.drained();
      return;
    }
    const peer = this.peers.get(id);
    dbg("peer", id, KIND_NAMES[kind], arg, kind <= Kind.LocalCandidate ? decoder.decode(a) : "");
    if (!peer) return;
    if (kind === Kind.LocalCandidate) peer.candidate(decoder.decode(a), decoder.decode(b));
    else if (kind === Kind.State) peer.state(arg);
    else if (kind === Kind.IceState) peer.iceState(arg);
    else if (kind === Kind.GatheringState) peer.gathering(arg);
    else if (kind === Kind.DataChannel) peer.incoming(arg, decoder.decode(a));
    // LocalDescription: read live from the connection when asked;
    // SignalingState: the connection keeps its own (see #settle).
  }
}

/** An RTCDataChannel over a libdatachannel channel id. */
class NativeDataChannel extends EventTarget {
  readonly label: string;
  readonly ordered = true;
  readonly protocol = "";
  readonly negotiated = false;
  readonly maxRetransmits = null;
  readonly maxPacketLifeTime = null;
  binaryType: BinaryType = "blob";
  readyState: RTCDataChannelState = "connecting";
  onopen: ((event: Event) => void) | null = null;
  onclose: ((event: Event) => void) | null = null;
  onclosing: ((event: Event) => void) | null = null;
  onerror: ((event: Event & { error: Error }) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onbufferedamountlow: ((event: Event) => void) | null = null;
  #threshold = 0;

  constructor(
    private readonly library: RtcLibrary,
    readonly id: number,
    label: string,
    private readonly owner: Set<NativeDataChannel>,
    /** Whether its connection has shown the certificate it has to. */
    readonly vouched: () => boolean,
  ) {
    super();
    this.label = label;
    library.channels.set(id, this);
    owner.add(this);
    library.watch();
  }

  get bufferedAmount(): number {
    return this.readyState === "closed"
      ? 0
      : Math.max(0, this.library.rtc.rtcGetBufferedAmount(this.id));
  }

  get bufferedAmountLowThreshold(): number {
    return this.#threshold;
  }
  set bufferedAmountLowThreshold(value: number) {
    this.#threshold = value;
    if (this.readyState !== "closed")
      this.library.rtc.rtcSetBufferedAmountLowThreshold(this.id, value);
  }

  send(data: string | ArrayBuffer | ArrayBufferView | Blob): void {
    if (this.readyState !== "open")
      throw new DOMException("RTCDataChannel.readyState is not 'open'", "InvalidStateError");
    let result: number;
    if (typeof data === "string")
      result = this.library.rtc.rtcSendMessage(this.id, cString(data), -1);
    else if (data instanceof ArrayBuffer)
      result = this.library.rtc.rtcSendMessage(this.id, new Uint8Array(data), data.byteLength);
    else if (ArrayBuffer.isView(data)) {
      const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      result = this.library.rtc.rtcSendMessage(this.id, bytes, bytes.byteLength);
    } else throw new TypeError("This RTCDataChannel sends strings and bytes, not Blobs");
    if (result < 0) {
      // The remote end closed the channel and its close event is still
      // queued. A browser's send() drops the message then, and the close
      // event follows; throwing here crashed the desktop from inside a
      // peer library's callback.
      if (!this.library.rtc.rtcIsOpen(this.id)) {
        this.readyState = "closing";
        return;
      }
      throw new DOMException(`The message was not sent (${String(result)})`, "OperationError");
    }
  }

  close(): void {
    if (this.readyState === "closing" || this.readyState === "closed") return;
    this.readyState = "closing";
    this.library.rtc.rtcClose(this.id);
  }

  #fire(type: string, event: Event): void {
    const handler = (this as unknown as Record<string, unknown>)[`on${type}`];
    if (typeof handler === "function") handler.call(this, event);
    this.dispatchEvent(event);
  }

  opened(): void {
    if (this.readyState !== "connecting") return;
    this.readyState = "open";
    if (this.#threshold)
      this.library.rtc.rtcSetBufferedAmountLowThreshold(this.id, this.#threshold);
    this.#fire("open", new Event("open"));
  }

  closed(): void {
    if (this.readyState === "closed") return;
    this.readyState = "closed";
    this.library.channels.delete(this.id);
    this.owner.delete(this);
    this.#fire("close", new Event("close"));
    this.library.rtc.rtcDelete(this.id);
  }

  failed(message: string): void {
    this.#fire("error", rtcEvent("error", { error: new Error(message) }));
  }

  received(bytes: Uint8Array, binary: boolean): void {
    if (this.readyState !== "open") return;
    const data = binary
      ? this.binaryType === "arraybuffer"
        ? bytes.buffer
        : new Blob([new Uint8Array(bytes)])
      : decoder.decode(bytes);
    this.#fire("message", new MessageEvent("message", { data }));
  }

  drained(): void {
    this.#fire("bufferedamountlow", new Event("bufferedamountlow"));
  }
}

/** An RTCPeerConnection over a libdatachannel peer connection id. */
class NativePeerConnection extends EventTarget {
  readonly id: number;
  connectionState: RTCPeerConnectionState = "new";
  iceConnectionState: RTCIceConnectionState = "new";
  iceGatheringState: RTCIceGatheringState = "new";
  signalingState: RTCSignalingState = "stable";
  onnegotiationneeded: ((event: Event) => void) | null = null;
  onicecandidate: ((event: RTCPeerConnectionIceEvent) => void) | null = null;
  onicegatheringstatechange: ((event: Event) => void) | null = null;
  oniceconnectionstatechange: ((event: Event) => void) | null = null;
  onconnectionstatechange: ((event: Event) => void) | null = null;
  onsignalingstatechange: ((event: Event) => void) | null = null;
  ondatachannel: ((event: RTCDataChannelEvent) => void) | null = null;
  readonly #library: RtcLibrary;
  readonly #channels = new Set<NativeDataChannel>();
  #refused = false;
  readonly #vouched = () => this.#isVouched();

  constructor(library: RtcLibrary, configuration: RTCConfiguration = {}) {
    super();
    this.#library = library;
    const servers = iceServerUrls(configuration.iceServers).join("\n");
    this.id = library.rtc.yrtc_peer_connection(cString(servers), 0);
    if (this.id < 0)
      throw new DOMException("The peer connection was not created", "OperationError");
    library.peers.set(this.id, this);
    library.watch();
    dbg("created", this.id, servers.replace(/:[^:@]*@/g, ":…@"));
  }

  #description(local: boolean): RTCSessionDescriptionInit | null {
    if (this.signalingState === "closed") return null;
    const rtc = this.#library.rtc;
    const sdp = this.#library.read((out, size) =>
      (local ? rtc.rtcGetLocalDescription : rtc.rtcGetRemoteDescription)(this.id, out, size),
    );
    const type = this.#library.read((out, size) =>
      (local ? rtc.rtcGetLocalDescriptionType : rtc.rtcGetRemoteDescriptionType)(
        this.id,
        out,
        size,
      ),
    );
    return sdp && type ? { type: type as RTCSdpType, sdp } : null;
  }

  get localDescription(): RTCSessionDescriptionInit | null {
    return this.#description(true);
  }
  get currentLocalDescription(): RTCSessionDescriptionInit | null {
    return this.#description(true);
  }
  get remoteDescription(): RTCSessionDescriptionInit | null {
    return this.#description(false);
  }
  get currentRemoteDescription(): RTCSessionDescriptionInit | null {
    return this.#description(false);
  }

  /** Settles a description call: a failure rejects; a success moves the
   *  signaling state as the W3C state machine says. libdatachannel changes
   *  its own state inside the call but reports it later from its thread, so
   *  that report could arrive after a newer call and is not used. */
  #settle(result: number, what: string, next: RTCSignalingState): void {
    this.#library.drain();
    if (result < 0) throw new DOMException(`${what} failed (${String(result)})`, "OperationError");
    if (this.signalingState === next || this.signalingState === "closed") return;
    this.signalingState = next;
    this.#fire("signalingstatechange", new Event("signalingstatechange"));
  }

  createOffer(): Promise<RTCSessionDescriptionInit> {
    return promiseFrom(() => {
      const sdp = this.#library.read((out, size) =>
        this.#library.rtc.rtcCreateOffer(this.id, out, size),
      );
      if (sdp === null) throw new DOMException("createOffer failed", "OperationError");
      return { type: "offer", sdp };
    });
  }

  setLocalDescription(description?: RTCLocalSessionDescriptionInit): Promise<void> {
    return promiseFrom(() => {
      if (this.signalingState === "closed")
        throw new DOMException("The peer connection is closed", "InvalidStateError");
      dbg("setLocalDescription", this.id, description?.type ?? "(implicit)");
      const kind = description?.type;
      const type = kind ? cString(kind) : null;
      const next: RTCSignalingState =
        kind === "rollback" || kind === "answer" || this.signalingState === "have-remote-offer"
          ? "stable"
          : "have-local-offer";
      this.#settle(
        this.#library.rtc.rtcSetLocalDescription(this.id, type ? pointer(type) : null),
        "setLocalDescription",
        next,
      );
    });
  }

  setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
    return promiseFrom(() => {
      if (this.signalingState === "closed")
        throw new DOMException("The peer connection is closed", "InvalidStateError");
      dbg("setRemoteDescription", this.id, description.type);
      const sdp =
        description.type === "rollback" || !description.sdp ? null : cString(description.sdp);
      this.#settle(
        this.#library.rtc.rtcSetRemoteDescription(
          this.id,
          sdp ? pointer(sdp) : null,
          cString(description.type),
        ),
        "setRemoteDescription",
        description.type === "offer" ? "have-remote-offer" : "stable",
      );
    });
  }

  addIceCandidate(candidate?: RTCIceCandidateInit | null): Promise<void> {
    return promiseFrom(() => {
      if (!candidate?.candidate) return; // end of candidates
      if (this.signalingState === "closed")
        throw new DOMException("The peer connection is closed", "InvalidStateError");
      const mid = candidate.sdpMid ? cString(candidate.sdpMid) : null;
      const result = this.#library.rtc.rtcAddRemoteCandidate(
        this.id,
        cString(candidate.candidate),
        mid ? pointer(mid) : null,
      );
      // An invalid candidate is the caller's error, as in a browser; one the
      // host cannot use (an address family or name it cannot reach) is not.
      if (result === -1) throw new DOMException("The ICE candidate is invalid", "OperationError");
      if (result < 0) dbg("candidate not used", this.id, candidate.candidate, result);
    });
  }

  createDataChannel(label: string): NativeDataChannel {
    if (this.signalingState === "closed")
      throw new DOMException("The peer connection is closed", "InvalidStateError");
    const dc = this.#library.rtc.yrtc_data_channel(this.id, cString(label));
    if (dc < 0) throw new DOMException("The data channel was not created", "OperationError");
    return new NativeDataChannel(this.#library, dc, label, this.#channels, this.#vouched);
  }

  /** The certificate the other end showed, as descriptionPrints writes one;
   *  null when it showed none, and while the connection is not connected. */
  shownCertificate(): string | null {
    return this.connectionState === "connected" ? this.#shown() : null;
  }

  #shown(): string | null {
    const shown = this.#library.read((out, size) =>
      this.#library.rtc.yrtc_shown_certificate(this.id, out, size),
    );
    return shown ? (descriptionPrints(`a=fingerprint:${shown}`)[0] ?? null) : null;
  }

  /** Asked once the handshake is over. A connection that has not shown the
   *  certificate its description names fails here, before anything of it is heard. */
  #isVouched(): boolean {
    if (this.#refused || this.signalingState === "closed") return false;
    const shown = this.#shown();
    if (shown && descriptionPrints(this.remoteDescription?.sdp ?? "").includes(shown)) return true;
    this.#refused = true;
    dbg("refused", this.id, shown ?? "no certificate");
    this.#library.rtc.rtcClosePeerConnection(this.id);
    this.connectionState = "failed";
    this.iceConnectionState = "failed";
    this.#fire("iceconnectionstatechange", new Event("iceconnectionstatechange"));
    this.#fire("connectionstatechange", new Event("connectionstatechange"));
    return false;
  }

  close(): void {
    if (this.signalingState === "closed") return;
    this.signalingState = "closed";
    this.connectionState = "closed";
    this.iceConnectionState = "closed";
    for (const channel of this.#channels) channel.close();
    this.#library.rtc.rtcClosePeerConnection(this.id);
    // Channels report their close from the queue; the connection is freed
    // once nothing more can arrive for it.
    this.#library.peers.delete(this.id);
    setTimeout(() => {
      this.#library.drain();
      this.#library.rtc.rtcDeletePeerConnection(this.id);
    }, 0);
  }

  #fire(type: string, event: Event): void {
    const handler = (this as unknown as Record<string, unknown>)[`on${type}`];
    if (typeof handler === "function") handler.call(this, event);
    this.dispatchEvent(event);
  }

  candidate(candidate: string, mid: string): void {
    const line = candidate.replace(/^a=/, "");
    const ufrag = /a=ice-ufrag:(\S+)/.exec(this.localDescription?.sdp ?? "")?.[1] ?? null;
    const init: RTCIceCandidateInit = {
      candidate: line,
      sdpMid: mid || "0",
      sdpMLineIndex: 0,
      usernameFragment: ufrag,
    };
    this.#fire(
      "icecandidate",
      rtcEvent("icecandidate", {
        candidate: { ...init, toJSON: () => init },
      }) as unknown as RTCPeerConnectionIceEvent,
    );
  }

  state(value: number): void {
    if (this.connectionState === "closed" || this.#refused) return;
    const next = CONNECTION_STATES[value] ?? this.connectionState;
    if (next === "connected" && !this.#isVouched()) return;
    this.connectionState = next;
    this.#fire("connectionstatechange", new Event("connectionstatechange"));
  }

  iceState(value: number): void {
    if (this.iceConnectionState === "closed" || this.#refused) return;
    this.iceConnectionState = ICE_STATES[value] ?? this.iceConnectionState;
    this.#fire("iceconnectionstatechange", new Event("iceconnectionstatechange"));
  }

  gathering(value: number): void {
    this.iceGatheringState = GATHERING_STATES[value] ?? this.iceGatheringState;
    this.#fire("icegatheringstatechange", new Event("icegatheringstatechange"));
    // A browser ends gathering with a null candidate.
    if (this.iceGatheringState === "complete")
      this.#fire(
        "icecandidate",
        rtcEvent("icecandidate", { candidate: null }) as unknown as RTCPeerConnectionIceEvent,
      );
  }

  incoming(dc: number, label: string): void {
    if (!this.#isVouched()) {
      this.#library.rtc.rtcDelete(dc);
      return;
    }
    const channel = new NativeDataChannel(this.#library, dc, label, this.#channels, this.#vouched);
    this.#fire(
      "datachannel",
      rtcEvent("datachannel", { channel }) as unknown as RTCDataChannelEvent,
    );
    // An announced channel may already be open; its open event is then
    // raised here, before any message that follows it in the queue.
    if (this.#library.rtc.rtcIsOpen(dc)) channel.opened();
  }
}

const libraries = new Map<string, RtcLibrary>();

/**
 * The native host's RTCPeerConnection class over the library at `path`.
 * It implements the data-channel subset documented above; it is typed as the
 * DOM class because that is the shape its callers (Trystero's `rtcPolyfill`,
 * the network probe) take, and `peer-connection.test.ts` holds the subset to
 * what Trystero actually calls by running Trystero's own peer over it.
 */
export function nativePeerConnectionClass(path: string): typeof RTCPeerConnection {
  let library = libraries.get(path);
  if (!library) libraries.set(path, (library = new RtcLibrary(path)));
  const owner = library;
  class RTCPeerConnection extends NativePeerConnection {
    constructor(configuration?: RTCConfiguration) {
      super(owner, configuration);
    }
  }
  return RTCPeerConnection as unknown as typeof globalThis.RTCPeerConnection;
}
