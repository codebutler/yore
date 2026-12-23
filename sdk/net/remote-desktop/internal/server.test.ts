import { strict as assert } from "node:assert";
import { expect, mock, test } from "bun:test";
import { bytesToHex } from "../../../std/hex.ts";
import type { JsonValue } from "../../../std/json-value.ts";
import * as actualKeys from "../../../system/identity/internal/keys.ts";
import * as actualApps from "../../../system/apps.ts";
import { systemTranscript } from "../../../system/identity/internal/system-signature.ts";
import { bindLifecycleHost } from "../../../platform/lifecycle.ts";
import {
  bindDesktopCapture,
  type DesktopCaptureSource,
} from "../../../platform/desktop-capture.ts";
import {
  bindDesktopRemoteInput,
  remoteDesktopPointerLockDelegate,
} from "../../../platform/desktop-remote-input.ts";
import { bindClipboardHost } from "../../../platform/clipboard.ts";
import {
  emitDesktopAudioPcm,
  hasDesktopAudioTapSubscribers,
} from "../../../platform/desktop-audio-tap.ts";
import { registerDesktopVideoCodec } from "../../../platform/desktop-video-codec.ts";
import type {
  DesktopKeySample,
  DesktopPointerSample,
} from "../../../platform/desktop-input-routing.ts";
import type { ByteMessage, Room } from "../../rooms.ts";
import { decidedProof } from "../../../system/yorenet/internal/testing/fake-connections.ts";
import {
  BINDING_TAG,
  REQUEST_TAG,
  VERSION,
  bindingFields,
  requestFields,
  type Decision,
  type DisplayResizeResult,
  type HostCaps,
  type Request,
} from "./protocol.ts";

const { generateKeypair, signBytes } = actualKeys;

async function runPhase7HostIntegration(): Promise<void> {
  interface PeerEndpoint {
    readonly peerId: string;
    readonly jsonHandlers: Map<string, Set<(msg: { from: string; data: unknown }) => void>>;
    readonly byteHandlers: Map<string, Set<(msg: ByteMessage) => void>>;
    readonly joinHandlers: Set<(peerId: string) => void>;
    readonly leaveHandlers: Set<(peerId: string) => void>;
    joined: boolean;
  }

  class InMemoryRoomHub {
    readonly #rooms = new Map<string, Map<string, PeerEndpoint>>();

    join(roomName: string, peerId: string): Room {
      let members = this.#rooms.get(roomName);
      if (!members) {
        members = new Map();
        this.#rooms.set(roomName, members);
      }
      const endpoint: PeerEndpoint = {
        peerId,
        jsonHandlers: new Map(),
        byteHandlers: new Map(),
        joinHandlers: new Set(),
        leaveHandlers: new Set(),
        joined: true,
      };
      const existing = [...members.values()];
      members.set(peerId, endpoint);
      for (const other of existing) {
        for (const fn of other.joinHandlers) fn(peerId);
      }
      const deliverJson = (channel: string, data: unknown, to?: string) => {
        if (!endpoint.joined) return;
        const targets = to
          ? [members.get(to)].filter((p): p is PeerEndpoint => !!p)
          : [...members.values()].filter((p) => p.peerId !== peerId);
        for (const target of targets) {
          for (const fn of target.jsonHandlers.get(channel) ?? []) fn({ from: peerId, data });
        }
      };
      const deliverBytes = (channel: string, bytes: Uint8Array, to?: string, meta?: unknown) => {
        if (!endpoint.joined) return;
        const targets = to
          ? [members.get(to)].filter((p): p is PeerEndpoint => !!p)
          : [...members.values()].filter((p) => p.peerId !== peerId);
        for (const target of targets) {
          for (const fn of target.byteHandlers.get(channel) ?? [])
            fn({ from: peerId, bytes: new Uint8Array(bytes), meta: (meta ?? null) as never });
        }
      };
      return {
        peerId,
        get joined() {
          return endpoint.joined;
        },
        peers: () => [...members.keys()].filter((id) => id !== peerId),
        onJoin(fn: (peer: string) => void) {
          endpoint.joinHandlers.add(fn);
          return () => endpoint.joinHandlers.delete(fn);
        },
        onLeave(fn: (peer: string) => void) {
          endpoint.leaveHandlers.add(fn);
          return () => endpoint.leaveHandlers.delete(fn);
        },
        channel(name: string) {
          return {
            send(data: unknown, to?: string) {
              deliverJson(name, data, to);
            },
            onMessage(fn: (msg: { from: string; data: unknown }) => void) {
              let set = endpoint.jsonHandlers.get(name);
              if (!set) {
                set = new Set();
                endpoint.jsonHandlers.set(name, set);
              }
              set.add(fn);
              return () => set.delete(fn);
            },
          };
        },
        byteChannel(name: string) {
          return {
            send(bytes: Uint8Array, to?: string, meta?: unknown) {
              deliverBytes(name, bytes, to, meta);
            },
            sendAwait(bytes: Uint8Array, to?: string, meta?: unknown) {
              deliverBytes(name, bytes, to, meta);
              return Promise.resolve();
            },
            onMessage(fn: (msg: ByteMessage) => void) {
              let set = endpoint.byteHandlers.get(name);
              if (!set) {
                set = new Set();
                endpoint.byteHandlers.set(name, set);
              }
              set.add(fn);
              return () => set.delete(fn);
            },
          };
        },
        leave() {
          if (!endpoint.joined) return;
          endpoint.joined = false;
          members.delete(peerId);
          for (const other of members.values()) {
            for (const fn of other.leaveHandlers) fn(peerId);
          }
        },
      } as unknown as Room;
    }
  }

  async function waitFor(condition: () => boolean, label: string, timeoutMs = 4000): Promise<void> {
    const deadline = performance.now() + timeoutMs;
    while (!condition()) {
      if (performance.now() > deadline) throw new Error(`Timed out waiting for: ${label}`);
      await Bun.sleep(10);
    }
  }

  const hub = new InMemoryRoomHub();
  const hostIdentity = {
    ...generateKeypair(),
    screenName: "HostDesktop",
  };

  const roomsUrl = new URL("../../rooms.ts", import.meta.url).href;
  const keysUrl = new URL("../../../system/identity/internal/keys.ts", import.meta.url).href;
  const notifyUrl = new URL("../../../system/notify.ts", import.meta.url).href;
  const appsUrl = new URL("../../../system/apps.ts", import.meta.url).href;

  await mock.module(roomsUrl, () => ({
    join: (name: string) => Promise.resolve(hub.join(name, "host-peer")),
  }));
  // Who has proven what is decided here, for every room of the host.
  const keys = new Map<string, string>();
  const proofs: ReturnType<typeof decidedProof>[] = [];
  const roomProof = await import("../../internal/room-proof.ts");
  await mock.module(new URL("../../internal/room-proof.ts", import.meta.url).href, () => ({
    ...roomProof,
    proveRoom: () => {
      const proof = decidedProof(keys);
      proofs.push(proof);
      return proof;
    },
  }));
  await mock.module(keysUrl, () => ({
    ...actualKeys,
    loadOrCreate: () => Promise.resolve(hostIdentity),
  }));
  await mock.module(notifyUrl, () => ({
    notify: () => {},
  }));
  await mock.module(appsUrl, () => ({
    ...actualApps,
    registerService: () => {},
    notifyServicesChanged: () => {},
  }));

  const { networkState } = await import("../../../system/yorenet.ts");
  const { lastCopiedText, rememberCopied } =
    await import("../../../system/clipboard/internal/clipboard.ts");
  const config = await import("../../../system/remote-desktop/internal/config.ts");
  const server = await import("./server.ts");

  interface FakeViewer {
    readonly peerId: string;
    readonly name: string;
    readonly keypair: ReturnType<typeof generateKeypair>;
    sid: string;
    privateRoom: Room | null;
    caps: HostCaps | null;
    control: boolean;
    lease: number;
    lastFrame: number;
    lastWidth: number;
    lastHeight: number;
    lastEncoding: string;
    framesReceived: number;
    clipboards: string[];
    resizeResults: DisplayResizeResult[];
    ptrLockRequests: boolean[];
    audioCount: number;
    closed: boolean;
    seq: number;
    clipSeq: number;
    resizeSeq: number;
    connect(lobbyRoom: Room, opts?: { codecs?: string[] }): Promise<Decision>;
    requestControl(): void;
    sendPointer(sample: DesktopPointerSample): void;
    sendClipboard(text: string): void;
    requestResize(width: number, height: number): void;
    reportPointerLock(locked: boolean): void;
    close(): void;
  }

  function createFakeViewer(peerId: string, name: string): FakeViewer {
    const keypair = generateKeypair();
    const viewer: FakeViewer = {
      peerId,
      name,
      keypair,
      sid: "",
      privateRoom: null,
      caps: null,
      control: false,
      lease: 0,
      lastFrame: 0,
      lastWidth: 0,
      lastHeight: 0,
      lastEncoding: "",
      framesReceived: 0,
      clipboards: [],
      resizeResults: [],
      ptrLockRequests: [],
      audioCount: 0,
      closed: false,
      seq: 0,
      clipSeq: 0,
      resizeSeq: 0,
      async connect(lobbyRoom, opts) {
        const id = crypto.randomUUID();
        const nonce = crypto.randomUUID();
        const body: Omit<Request, "sig"> = {
          v: VERSION,
          id,
          nonce,
          from: peerId,
          to: "host-peer",
          pubkey: keypair.nostrPubkey,
          name,
        };
        const sig = bytesToHex(
          await signBytes(keypair.nostrPrivKey, systemTranscript(REQUEST_TAG, requestFields(body))),
        );
        let resolveDecision!: (decision: Decision) => void;
        const decided = new Promise<Decision>((resolve) => {
          resolveDecision = resolve;
        });
        const offDecide = lobbyRoom.channel("decide").onMessage(({ data }) => {
          const d = data as unknown as Decision;
          if (d.id === id) resolveDecision(d);
        });
        lobbyRoom.channel("request").send({ ...body, sig } as unknown as JsonValue, "host-peer");
        const resolved = await Promise.race([
          decided,
          Bun.sleep(4000).then(() => {
            throw new Error(`Timed out waiting for: ${name} decision`);
          }),
        ]);
        offDecide();
        if (!resolved.ok) return resolved;

        viewer.sid = resolved.sid;
        const room = hub.join(resolved.sid, peerId);
        viewer.privateRoom = room;
        room.channel("caps").onMessage(({ data }) => {
          viewer.caps = data as unknown as HostCaps;
        });
        room.channel("grant").onMessage(({ data }) => {
          const g = data as unknown as { control: boolean; lease: number };
          viewer.control = g.control;
          viewer.lease = g.lease;
        });
        room.channel("clip").onMessage(({ data }) => {
          const m = data as unknown as { text: string };
          viewer.clipboards.push(m.text);
        });
        room.channel("resize").onMessage(({ data }) => {
          viewer.resizeResults.push(data as unknown as DisplayResizeResult);
        });
        room.channel("ptrlock").onMessage(({ data }) => {
          const m = data as unknown as { locked: boolean };
          viewer.ptrLockRequests.push(m.locked);
        });
        room.channel("close").onMessage(() => {
          viewer.closed = true;
        });
        room.byteChannel("audio").onMessage(() => {
          viewer.audioCount++;
        });
        room.byteChannel("pixels").onMessage(({ meta }) => {
          const m = meta as unknown as {
            frame: number;
            part: number;
            parts: number;
            logicalWidth: number;
            logicalHeight: number;
            encoding: string;
          };
          if (m.part === m.parts - 1) {
            viewer.lastFrame = m.frame;
            viewer.lastWidth = m.logicalWidth;
            viewer.lastHeight = m.logicalHeight;
            viewer.lastEncoding = m.encoding;
            viewer.framesReceived++;
            room.channel("ack").send({ sid: viewer.sid, frame: m.frame }, "host-peer");
          }
        });

        const bindingBody = {
          v: VERSION,
          sid: resolved.sid,
          nonce,
          from: peerId,
          to: "host-peer",
          pubkey: keypair.nostrPubkey,
        };
        const bindingSig = bytesToHex(
          await signBytes(
            keypair.nostrPrivKey,
            systemTranscript(BINDING_TAG, bindingFields(bindingBody)),
          ),
        );
        const codecs = opts?.codecs ?? [];
        room.channel("caps").send(
          {
            sid: resolved.sid,
            formats: ["tiles-deflate"],
            features: [
              "clipboard",
              "resize",
              "pointer-lock",
              "audio",
              ...(codecs.length ? ["video"] : []),
            ],
            ...(codecs.length ? { codecs } : {}),
          },
          "host-peer",
        );
        room.channel("bind").send({ ...bindingBody, sig: bindingSig }, "host-peer");
        await Bun.sleep(25);
        room.channel("ready").send(resolved.sid, "host-peer");
        await waitFor(() => viewer.framesReceived >= 1, `${name} first frame`);
        return resolved;
      },
      requestControl() {
        viewer.privateRoom?.channel("ctrlreq").send(viewer.sid, "host-peer");
      },
      sendPointer(sample) {
        viewer.privateRoom?.channel("input").send(
          {
            sid: viewer.sid,
            frame: viewer.lastFrame,
            seq: ++viewer.seq,
            lease: viewer.lease,
            type: "pointer",
            sample,
          } as unknown as JsonValue,
          "host-peer",
        );
      },
      sendClipboard(text) {
        viewer.privateRoom
          ?.channel("clip")
          .send({ v: VERSION, sid: viewer.sid, seq: ++viewer.clipSeq, text }, "host-peer");
      },
      requestResize(width, height) {
        viewer.privateRoom?.channel("resize").send(
          {
            v: VERSION,
            sid: viewer.sid,
            seq: ++viewer.resizeSeq,
            lease: viewer.lease,
            width,
            height,
          },
          "host-peer",
        );
      },
      reportPointerLock(locked) {
        viewer.privateRoom
          ?.channel("ptrlock")
          .send({ v: VERSION, sid: viewer.sid, lease: viewer.lease, locked }, "host-peer");
      },
      close() {
        viewer.privateRoom?.channel("close").send(viewer.sid, "host-peer");
        viewer.privateRoom?.leave();
        viewer.closed = true;
      },
    };
    return viewer;
  }

  let displayWidth = 800;
  let displayHeight = 600;
  let frameSeed = 1;
  let resetDisplayCalls = 0;
  const captureListeners = new Set<() => void>();
  const triggerCapture = () => {
    frameSeed = (frameSeed + 1) % 250;
    for (const fn of captureListeners) fn();
  };

  const makeDummyPng = (width: number, height: number): Uint8Array => {
    const png = new Uint8Array(33);
    png.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
    const view = new DataView(png.buffer);
    view.setUint32(16, width, false);
    view.setUint32(20, height, false);
    png[32] = frameSeed;
    return png;
  };

  const captureSource: DesktopCaptureSource = {
    backend: "browser-skia",
    available: () => true,
    supportsResize: true,
    resize(width, height) {
      displayWidth = width;
      displayHeight = height;
      triggerCapture();
      return true;
    },
    resetDisplay() {
      resetDisplayCalls++;
      displayWidth = 800;
      displayHeight = 600;
    },
    snapshot() {
      const data = new Uint8ClampedArray(displayWidth * displayHeight * 4);
      data[0] = frameSeed;
      data[3] = 255;
      return Promise.resolve({
        width: displayWidth,
        height: displayHeight,
        logicalWidth: displayWidth,
        logicalHeight: displayHeight,
        pixels: { width: displayWidth, height: displayHeight, data },
        encodePng: () => Promise.resolve(makeDummyPng(displayWidth, displayHeight)),
      });
    },
    onChanged(listener) {
      captureListeners.add(listener);
      return () => captureListeners.delete(listener);
    },
  };

  const receivedPointers: DesktopPointerSample[] = [];
  const receivedKeys: DesktopKeySample[] = [];
  let cancelCalls = 0;
  let hostClipboardWritten = "";

  const releaseLifecycle = bindLifecycleHost({
    isPageHidden: () => false,
    onPageHide: () => () => {},
    onVisibilityChange: () => () => {},
    onUnhandledRejection: () => () => {},
  });
  const releaseCapture = bindDesktopCapture(captureSource);
  const releaseRemoteInput = bindDesktopRemoteInput({
    pointer(sample) {
      receivedPointers.push(sample);
      return true;
    },
    wheel: () => true,
    key(sample) {
      receivedKeys.push(sample);
    },
    text() {},
    preedit() {},
    cancelComposition() {},
    cancel() {
      cancelCalls++;
    },
  });
  const releaseClipboard = bindClipboardHost({
    readText: () => Promise.resolve(hostClipboardWritten),
    writeText(text) {
      hostClipboardWritten = text;
      return Promise.resolve(true);
    },
    readImage: () => Promise.resolve(null),
    writeImage: () => Promise.resolve(false),
  });

  let videoEncoderReturnsNull = false;
  const unregisterCodec = registerDesktopVideoCodec({
    name: "test-vcodec",
    createEncoder: () => ({
      encode(pixels, forceKeyframe) {
        if (videoEncoderReturnsNull) return Promise.resolve(null);
        return Promise.resolve({
          bytes: new Uint8Array([pixels.data[0] ?? 0, forceKeyframe ? 1 : 0, 9, 9]),
          keyframe: forceKeyframe,
        });
      },
      close() {},
    }),
    createDecoder: () => null,
  });

  try {
    networkState.set("online");
    config.setMaxViewers(2);
    config.setClipboardSync("off");
    config.setAllowResize(false);
    config.setAudioEnabled(false);
    config.setAllowPointerLock(true);
    config.setEnabled(true);

    const { startOwnDesktop } = await import("./own-desktop.ts");
    await startOwnDesktop();

    const v1 = createFakeViewer("viewer-1", "Alice");
    const v2 = createFakeViewer("viewer-2", "Bob");
    const v3 = createFakeViewer("viewer-3", "Charlie");

    for (const v of [v1, v2, v3]) {
      config.access.trust(v.keypair.nostrPubkey, v.name, "view");
      config.access.trust(v.keypair.nostrPubkey, v.name, "control");
    }

    const lobby1 = hub.join("desktop", v1.peerId);
    const lobby2 = hub.join("desktop", v2.peerId);
    const lobby3 = hub.join("desktop", v3.peerId);

    // 0. A request signed by a trusted key, from a computer that proves none or
    // another one, is denied without a question.
    assert.equal((await v1.connect(lobby1)).reason, "denied");
    keys.set(v1.peerId, v2.keypair.nostrPubkey);
    assert.equal((await v1.connect(lobby1)).reason, "denied");
    assert.equal(server.activeRemoteDesktopSessions().length, 0);
    for (const v of [v1, v2, v3]) keys.set(v.peerId, v.keypair.nostrPubkey);

    // 1. Multiple simultaneous viewers + maxViewers limit
    const d1 = await v1.connect(lobby1, { codecs: ["test-vcodec"] });
    assert.equal(d1.ok, true);
    assert.equal(v1.lastEncoding, "video", "v1 should negotiate registered video codec hook");
    assert.equal(v1.caps?.videoCodec, "test-vcodec");

    const d2 = await v2.connect(lobby2);
    assert.equal(d2.ok, true);
    assert.equal(server.activeRemoteDesktopSessions().length, 2);
    await waitFor(() => v1.caps?.viewers === 2 && v2.caps?.viewers === 2, "viewer count fan-out");

    // 3rd viewer rejected with busy when maxViewers === 2
    const d3 = await v3.connect(lobby3);
    assert.equal(d3.ok, false);
    assert.equal(d3.reason, "busy");

    // Video codec fallback: when encoder returns null, falls back to baseline PNG/tiles seamlessly.
    videoEncoderReturnsNull = true;
    const v1Before = v1.framesReceived;
    triggerCapture();
    await waitFor(() => v1.framesReceived > v1Before, "v1 fallback frame");
    assert.notEqual(v1.lastEncoding, "video");
    videoEncoderReturnsNull = false;

    // 2. Single-controller arbitration: v1 controls, v2 read-only, then v2 takes over
    v1.requestControl();
    await waitFor(() => v1.control && v1.lease === 1, "v1 control grant");
    assert.equal(v2.control, false);

    v1.sendPointer({ type: "move", x: 100, y: 50 });
    v2.sendPointer({ type: "move", x: 200, y: 60 });
    assert.equal(receivedPointers.length, 1);
    assert.equal(receivedPointers[0]?.x, 100);

    const cancelsBeforeTransfer = cancelCalls;
    v2.requestControl();
    await waitFor(() => v2.control && !v1.control, "control transfer v1 -> v2");
    assert.ok(cancelCalls > cancelsBeforeTransfer, "v1 input should be cancelled on transfer");
    v1.sendPointer({ type: "move", x: 111, y: 222 });
    assert.equal(receivedPointers.length, 1);
    v2.sendPointer({ type: "move", x: 300, y: 120 });
    assert.equal(receivedPointers.length, 2);
    assert.equal(receivedPointers[1]?.x, 300);

    // 3. Policy-gated bidirectional clipboard sync
    rememberCopied("secret-while-off");
    assert.deepEqual(v1.clipboards, []);
    assert.deepEqual(v2.clipboards, []);

    config.setClipboardSync("host-to-client");
    rememberCopied("from-host-1");
    assert.deepEqual(v1.clipboards, ["from-host-1"]);
    assert.deepEqual(v2.clipboards, ["from-host-1"]);
    v2.sendClipboard("blocked-in-host-to-client");
    assert.equal(lastCopiedText(), "from-host-1");

    config.setClipboardSync("bidirectional");
    v1.sendClipboard("rejected-readonly");
    assert.equal(lastCopiedText(), "from-host-1");
    v2.sendClipboard("from-controller-v2");
    assert.equal(lastCopiedText(), "from-controller-v2");
    assert.equal(hostClipboardWritten, "from-controller-v2");
    assert.deepEqual(v1.clipboards, ["from-host-1", "from-controller-v2"]);
    assert.deepEqual(v2.clipboards, ["from-host-1"]);

    // 4. Virtual display / guest resize negotiation + controlled lease re-arm
    v2.requestResize(1024, 600);
    await waitFor(() => v2.resizeResults.length === 1, "denied resize result");
    const firstResize = v2.resizeResults[0];
    if (!firstResize) throw new Error("expected denied resize result");
    assert.equal(firstResize.accepted, false);
    assert.equal(firstResize.reason, "denied");

    config.setAllowResize(true);
    const oldLease = v2.lease;
    v2.requestResize(1024, 600);
    await waitFor(
      () =>
        v2.resizeResults.length === 2 &&
        v2.lastWidth === 1024 &&
        v2.lastHeight === 600 &&
        v1.lastWidth === 1024 &&
        v1.lastHeight === 600 &&
        v2.control &&
        v2.lease > oldLease,
      "virtual display resize + control lease re-arm",
    );
    assert.equal(v2.resizeResults[1]?.accepted, true);

    // 5. Native pointer-lock relative-motion forwarding
    const delegate = remoteDesktopPointerLockDelegate();
    if (!delegate)
      throw new Error("pointer-lock delegate must be installed for controlling viewer");
    const hostLockStates: boolean[] = [];
    delegate.request((locked) => hostLockStates.push(locked));
    await waitFor(() => v2.ptrLockRequests.includes(true), "viewer pointer-lock request");
    v2.reportPointerLock(true);
    assert.deepEqual(hostLockStates, [true]);

    v2.sendPointer({ type: "move", x: 512, y: 300, movementX: 14, movementY: -9 });
    assert.equal(receivedPointers.at(-1)?.movementX, 14);
    assert.equal(receivedPointers.at(-1)?.movementY, -9);

    server.revokeRemoteDesktopControl();
    assert.equal(v2.control, false);
    assert.deepEqual(hostLockStates, [true, false]);
    assert.equal(server.activeRemoteDesktopSessions().length, 2);

    // 6. Audio forwarding
    assert.equal(hasDesktopAudioTapSubscribers(), false);
    config.setAudioEnabled(true);
    assert.equal(hasDesktopAudioTapSubscribers(), true);
    emitDesktopAudioPcm(48000, [new Float32Array([0.5, -0.5]), new Float32Array([-0.25, 0.25])]);
    await waitFor(
      () => v1.audioCount === 1 && v2.audioCount === 1,
      "audio fan-out to both viewers",
    );
    config.setAudioEnabled(false);
    assert.equal(hasDesktopAudioTapSubscribers(), false);

    // 7. Per-viewer stop keeps remaining viewer live, and final close resets virtual display
    server.stopRemoteDesktopSession(v1.sid);
    await waitFor(() => v1.closed && server.activeRemoteDesktopSessions().length === 1, "stop v1");
    await waitFor(() => v2.caps?.viewers === 1, "viewer count drops to 1");
    assert.equal(resetDisplayCalls, 0);

    // 8. A viewer whose proof ends hears nothing more, and its session is over.
    const before = v2.framesReceived;
    keys.set(v2.peerId, v3.keypair.nostrPubkey);
    triggerCapture();
    v2.sendPointer({ type: "move", x: 1, y: 1 });
    for (const proof of proofs) proof.changed(v2.peerId);
    await waitFor(() => server.activeRemoteDesktopSessions().length === 0, "all viewers closed");
    assert.equal(v2.framesReceived, before);
    assert.equal(resetDisplayCalls, 1, "virtual display should reset when last viewer leaves");

    lobby1.leave();
    lobby2.leave();
    lobby3.leave();
  } finally {
    server.stop();
    unregisterCodec();
    releaseClipboard();
    releaseRemoteInput();
    releaseCapture();
    releaseLifecycle();
    config.setEnabled(false);
    config.setClipboardSync("off");
    config.setMaxViewers(config.DEFAULT_MAX_VIEWERS);
    config.setAllowResize(false);
    config.setAudioEnabled(false);
    config.setAllowPointerLock(true);
    mock.restore();
  }
}

if (process.env.YORE_RD_SERVER_HARNESS === "1") {
  await runPhase7HostIntegration();
} else {
  test("Remote Desktop host supports multi-viewer fan-out, clipboard sync, virtual display resize, pointer-lock forwarding, audio, and video codec hooks", async () => {
    const child = Bun.spawn([process.execPath, import.meta.filename], {
      env: { ...process.env, YORE_RD_SERVER_HARNESS: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect({ exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  }, 15_000);
}
