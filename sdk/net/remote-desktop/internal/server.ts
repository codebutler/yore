import { join, type Room } from "../../rooms.ts";
import { loadOrCreate } from "../../../system/identity/internal/keys.ts";
import { signSystem, verifySystem } from "../../../system/identity/internal/system-signature.ts";
import { networkState } from "../../../system/yorenet.ts";
import { screensaverActive } from "../../../system/screensaver/internal/active.ts";
import {
  onRemoteDesktopClientActivity,
  remoteDesktopClientActive,
} from "../../../system/remote-desktop/internal/client-activity.ts";
import { desktopCapture, type DesktopCaptureBitmap } from "../../../platform/desktop-capture.ts";
import { isPageHidden, onPageHide, onVisibilityChange } from "../../../platform/lifecycle.ts";
import { desktopImageDecoder } from "../../../platform/desktop-image.ts";
import { DesktopTileEncoder } from "../../../platform/desktop-tile-encoder.ts";
import { acquireRemoteDesktopLobby } from "./lobby.ts";
import { remoteDesktopFramesDebug, remoteDesktopTransportDebug } from "./transport-debug.ts";
import {
  desktopRemoteInput,
  remoteDesktopInputActive,
  setRemoteDesktopControlActive,
} from "../../../platform/desktop-remote-input.ts";
import { notifyServicesChanged, registerService } from "../../../system/apps.ts";
import { access, enabled } from "../../../system/remote-desktop/internal/config.ts";
import { askPeer } from "../../../system/yorenet/internal/peer-request.ts";
import { RemoteDesktopInvites } from "../../../system/remote-desktop/internal/invites.ts";
import {
  framePacingDelay,
  initialCapturePressure,
  nextCapturePressure,
  type CapturePressure,
} from "../../../system/remote-desktop/internal/capture-pressure.ts";
import {
  APP,
  VERSION,
  MAX_IMAGE_BYTES,
  MAX_PIXELS,
  CHUNK_BYTES,
  HELLO_TAG,
  REQUEST_TAG,
  DECISION_TAG,
  BINDING_TAG,
  helloFields,
  requestFields,
  decisionFields,
  parseRequest,
  parseRequestCancel,
  parseRemoteInput,
  inputMatchesControlLease,
  parseSessionBinding,
  bindingFields,
  type HostHello,
  type Request,
  type Decision,
} from "./protocol.ts";

interface HostedSession {
  readonly sid: string;
  readonly requestId: string;
  readonly requestNonce: string;
  readonly peer: string;
  readonly name: string;
  readonly pubkey: string;
  readonly room: Room;
  stopCapture: () => void;
  closed: boolean;
  dirty: boolean;
  busy: boolean;
  awaitingAck: number;
  awaitingAckAt: number;
  frame: number;
  peerJoined: boolean;
  peerBound: boolean;
  deflateRequested: boolean;
  deflateTiles: boolean;
  bindingPending: boolean;
  joinTimer: ReturnType<typeof setTimeout> | null;
  healthTimer: ReturnType<typeof setInterval> | null;
  timer: ReturnType<typeof setTimeout> | null;
  /** When the last capture began; pacing targets frame-start intervals so ACK RTT is not added on top. */
  frameStartedAt: number;
  capturePressure: CapturePressure;
  ackTimer: ReturnType<typeof setTimeout> | null;
  control: boolean;
  controlLease: number;
  nextControlLease: number;
  controlFrame: number;
  controlPending: boolean;
  controlApproval: AbortController | null;
  controlRequestedAt: number;
  presentedFrame: number;
  logicalWidth: number;
  logicalHeight: number;
  pixelWidth: number;
  pixelHeight: number;
  lastPng: Uint8Array | null;
  keyframeRequired: boolean;
  readonly tileEncoder: DesktopTileEncoder;
  lastResyncAt: number;
  inputCount: number;
  lastInputSequence: number;
  inputEpoch: number;
  acceptedInputs: number;
  rejectedInputs: number;
  coalescedChanges: number;
  preferPixels: boolean;
  slowBitmapFrames: number;
  lastHeartbeat: number;
}

let lobby: Room | null = null;
let releaseLobby: (() => void) | null = null;
let lobbyCleanups: Array<() => void> = [];
let session: HostedSession | null = null;
let booted = false;
let joining = false;
let restartAfterJoin = false;
let generation = 0;
let pendingApproval: {
  readonly peer: string;
  readonly id: string;
  readonly nonce: string;
  readonly abort: AbortController;
} | null = null;
const requestReplay = new Map<string, number>();
const cancelledRequests = new Map<string, { nonce: string; expires: number }>();
const peerRequestAt = new Map<string, number>();
const invites = new RemoteDesktopInvites();
let unsubs: Array<() => void> = [];

/** A short-lived deep link pins the advertised host key; it never skips consent. */
export async function createRemoteDesktopInvite(): Promise<string> {
  const joined = () => lobby?.joined;
  if (!enabled.get() || isPageHidden() || !joined() || !desktopCapture()?.available())
    throw new Error("Enable Remote Desktop and wait for YoreNet before making an invite");
  const identity = await loadOrCreate();
  if (!enabled.get() || isPageHidden() || !joined())
    throw new Error("Remote Desktop is no longer available");
  const token = invites.issue();
  return `porthole:join?key=${identity.nostrPubkey}&invite=${token}`;
}

export function activeRemoteDesktopSession(): {
  readonly peer: string;
  readonly name: string;
  readonly pubkey: string;
  readonly control: boolean;
} | null {
  return session && !session.closed
    ? { peer: session.peer, name: session.name, pubkey: session.pubkey, control: session.control }
    : null;
}

function closeSession(expected = session): void {
  if (!expected || expected.closed) return;
  expected.closed = true;
  expected.controlApproval?.abort();
  expected.controlApproval = null;
  expected.tileEncoder.close();
  if (expected.control)
    try {
      desktopRemoteInput()?.cancel();
    } catch (error) {
      console.warn("[remote-desktop] input cleanup failed", error);
    }
  setRemoteDesktopControlActive(false);
  expected.stopCapture();
  if (expected.joinTimer) clearTimeout(expected.joinTimer);
  if (expected.healthTimer) clearInterval(expected.healthTimer);
  if (expected.timer) clearTimeout(expected.timer);
  if (expected.ackTimer) clearTimeout(expected.ackTimer);
  expected.room.channel("close").send(expected.sid, expected.peer);
  expected.room.leave();
  if (session === expected) session = null;
  notifyServicesChanged();
}

export function stopRemoteDesktopSession(): void {
  if (remoteDesktopInputActive()) return;
  closeSession();
}

export function revokeRemoteDesktopControl(): void {
  if (remoteDesktopInputActive()) return;
  const current = session;
  if (!current || !current.control) return;
  current.control = false;
  current.controlLease = 0;
  current.controlFrame = 0;
  try {
    desktopRemoteInput()?.cancel();
  } catch (error) {
    console.warn("[remote-desktop] input cleanup failed", error);
  }
  setRemoteDesktopControlActive(false);
  current.room.channel("grant").send({ sid: current.sid, control: false, lease: 0 }, current.peer);
  notifyServicesChanged();
}

function scheduleFrame(current: HostedSession): void {
  if (
    current.closed ||
    !current.peerJoined ||
    current.busy ||
    current.awaitingAck ||
    !current.dirty ||
    current.timer
  )
    return;
  current.timer = setTimeout(
    () => {
      current.timer = null;
      void sendFrame(current).catch((error: unknown) => {
        console.warn("[remote-desktop] frame failed", error);
        closeSession(current);
      });
    },
    framePacingDelay(performance.now() - current.frameStartedAt),
  );
}

async function sendFrame(current: HostedSession): Promise<void> {
  // Session shutdown can happen during every asynchronous capture/encode/send.
  const isClosed = () => current.closed;
  if (
    current.closed ||
    !current.peerJoined ||
    current.busy ||
    current.awaitingAck ||
    !current.dirty
  )
    return;
  const capture = desktopCapture();
  if (!capture?.available()) {
    closeSession(current);
    return;
  }
  current.busy = true;
  current.dirty = false;
  const started = performance.now();
  current.frameStartedAt = started;
  const capturedScale = current.capturePressure.scale;
  let snapshotBitmap: DesktopCaptureBitmap | null = null;
  try {
    const image = await capture.snapshot({
      scale: capturedScale,
      preferPixels: current.preferPixels,
    });
    const capturedAt = performance.now();
    if (isClosed()) return;
    const preencoded = image?.png;
    const rawPixels = image?.pixels;
    const bitmap = image?.bitmap;
    snapshotBitmap = bitmap ?? null;
    if (
      !image ||
      (!preencoded && !rawPixels && !bitmap) ||
      (preencoded && (!preencoded.length || preencoded.length > MAX_IMAGE_BYTES)) ||
      (rawPixels &&
        (rawPixels.width !== image.width ||
          rawPixels.height !== image.height ||
          rawPixels.data.length !== image.width * image.height * 4)) ||
      (bitmap && (bitmap.width !== image.width || bitmap.height !== image.height)) ||
      !Number.isSafeInteger(image.width) ||
      !Number.isSafeInteger(image.height) ||
      image.width < 1 ||
      image.height < 1 ||
      image.width > 4096 ||
      image.height > 4096 ||
      image.width * image.height > MAX_PIXELS ||
      !Number.isSafeInteger(image.logicalWidth) ||
      !Number.isSafeInteger(image.logicalHeight) ||
      image.logicalWidth < 1 ||
      image.logicalHeight < 1 ||
      image.logicalWidth > 4096 ||
      image.logicalHeight > 4096
    )
      throw new Error("Desktop frame unavailable or too large");
    const logicalChanged =
      current.logicalWidth !== image.logicalWidth || current.logicalHeight !== image.logicalHeight;
    const pixelChanged = current.pixelWidth !== image.width || current.pixelHeight !== image.height;
    if (logicalChanged || pixelChanged) {
      current.logicalWidth = image.logicalWidth;
      current.logicalHeight = image.logicalHeight;
      current.pixelWidth = image.width;
      current.pixelHeight = image.height;
      current.lastPng = null;
      current.keyframeRequired = true;
      if (logicalChanged) {
        current.presentedFrame = 0;
        current.capturePressure = initialCapturePressure();
        current.dirty = true;
        // Logical input coordinates changed; an old control grant cannot
        // authorize input against the new desktop geometry.
        if (current.control) revokeRemoteDesktopControl();
      }
    }
    const previous = current.keyframeRequired ? null : current.lastPng;
    if (
      preencoded &&
      previous?.length === preencoded.length &&
      previous.every((byte, index) => byte === preencoded[index])
    )
      return;
    let pixels = bitmap ? null : rawPixels;
    if (!bitmap && !pixels) {
      if (!preencoded) throw new Error("Desktop frame has no pixel source");
      pixels = await desktopImageDecoder().decode(preencoded, image.width, image.height);
    }
    if (isClosed()) return;
    let tiles: Uint8Array | null;
    if (bitmap) tiles = await current.tileEncoder.encodeBitmap(bitmap, current.deflateTiles);
    else {
      if (!pixels) throw new Error("Desktop frame has no pixel source");
      tiles = await current.tileEncoder.encode(pixels, current.deflateTiles);
    }
    const comparedAt = performance.now();
    if (bitmap) {
      current.slowBitmapFrames = comparedAt - capturedAt > 150 ? current.slowBitmapFrames + 1 : 0;
      if (current.slowBitmapFrames >= 2) current.preferPixels = true;
    }
    if (isClosed()) return;
    if (tiles?.length === 0 && !current.keyframeRequired) {
      const processingMs = updateCapturePressure(current, capture.supportsScale === true, started);
      remoteDesktopFramesDebug("host-idle", {
        processingMs: Math.round(processingMs),
        scale: capturedScale,
      });
      current.lastPng = preencoded ?? null;
      return;
    }
    const compressed = current.deflateTiles ? current.tileEncoder.compressed : null;
    const tilePayload =
      compressed && (!tiles || compressed.length < tiles.length) ? compressed : tiles;
    const canUseTiles = !current.keyframeRequired && !!tilePayload?.length && current.frame > 0;
    // A small delta can go straight from the RGBA worker to the wire. Larger
    // changes still compare against a PNG so full-window redraws stay compact.
    let png = preencoded;
    let pngSource = preencoded ? "capture" : "none";
    if (!png && (!canUseTiles || tilePayload.length > 64 * 1024)) {
      png = (await current.tileEncoder.encodePng()) ?? undefined;
      if (isClosed()) return;
      if (png) pngSource = "worker";
      else {
        if (!image.encodePng) throw new Error("Desktop frame has no PNG encoder");
        png = await image.encodePng();
        pngSource = "capture-fallback";
      }
      if (isClosed()) return;
    }
    if (png && (!png.length || png.length > MAX_IMAGE_BYTES))
      throw new Error("Desktop frame unavailable or too large");
    const encodedAt = performance.now();
    const useTiles = canUseTiles && (!png || tilePayload.length < png.length);
    const payload = useTiles ? tilePayload : png;
    if (!payload) throw new Error("Desktop frame has no keyframe payload");
    const base = useTiles ? current.frame : 0;
    const processingMs = updateCapturePressure(current, capture.supportsScale === true, started);
    current.lastPng = preencoded ?? null;
    current.keyframeRequired = false;
    const frame = ++current.frame;
    const parts = Math.ceil(payload.length / CHUNK_BYTES);
    current.awaitingAck = frame;
    current.awaitingAckAt = performance.now();
    current.ackTimer = setTimeout(() => {
      closeSession(current);
    }, 30_000);
    remoteDesktopFramesDebug("host-frame", {
      frame,
      encoding: useTiles ? (payload === compressed ? "tiles-deflate" : "tiles") : "png",
      pngSource,
      width: image.width,
      height: image.height,
      logicalWidth: image.logicalWidth,
      logicalHeight: image.logicalHeight,
      bytes: payload.length,
      parts,
      processingMs: Math.round(processingMs),
      captureMs: Math.round(capturedAt - started),
      compareMs: Math.round(comparedAt - capturedAt),
      pngMs: Math.round(encodedAt - comparedAt),
      changedTiles: tiles?.length
        ? new DataView(tiles.buffer, tiles.byteOffset, tiles.byteLength).getUint32(0, false)
        : 0,
      coalescedChanges: current.coalescedChanges,
      captureBackend: capture.backend ?? "unknown",
      readback: bitmap ? "bitmap-worker" : "pixels",
      scale: capturedScale,
    });
    current.coalescedChanges = 0;
    const sendStarted = performance.now();
    const chunks = current.room.byteChannel("pixels");
    for (let part = 0; part < parts; part++) {
      if (isClosed()) return;
      const bytes = payload.subarray(part * CHUNK_BYTES, (part + 1) * CHUNK_BYTES);
      await chunks.sendAwait(bytes, current.peer, {
        v: VERSION,
        sid: current.sid,
        frame,
        encoding: useTiles ? (payload === compressed ? "tiles-deflate" : "tiles") : "png",
        base,
        part,
        parts,
        length: payload.length,
        width: image.width,
        height: image.height,
        logicalWidth: image.logicalWidth,
        logicalHeight: image.logicalHeight,
      });
    }
    remoteDesktopFramesDebug("host-sent", {
      frame,
      bytes: payload.length,
      sendMs: Math.round(performance.now() - sendStarted),
    });
  } finally {
    snapshotBitmap?.close();
    current.busy = false;
    scheduleFrame(current);
  }
}

function updateCapturePressure(current: HostedSession, scalable: boolean, started: number): number {
  const now = performance.now();
  const processingMs = now - started;
  const previous = current.capturePressure;
  current.capturePressure = nextCapturePressure(previous, processingMs, now, scalable);
  if (current.capturePressure.scale !== previous.scale)
    remoteDesktopTransportDebug("host-scale", {
      from: previous.scale,
      to: current.capturePressure.scale,
      processingMs: Math.round(processingMs),
    });
  return processingMs;
}

async function reply(
  room: Room,
  request: Request,
  ok: boolean,
  sid = "",
  secret = "",
  reason: Decision["reason"] = ok ? "" : "denied",
): Promise<void> {
  const identity = await loadOrCreate();
  const body: Omit<Decision, "sig"> = {
    v: VERSION,
    id: request.id,
    nonce: request.nonce,
    from: room.peerId,
    to: request.from,
    pubkey: identity.nostrPubkey,
    ok,
    reason,
    sid,
    secret,
  };
  const sig = await signSystem(identity.nostrPubkey, DECISION_TAG, decisionFields(body));
  room.channel("decide").send({ ...body, sig }, request.from);
}

async function accept(value: unknown, from: string, room: Room, started: number): Promise<void> {
  const request = parseRequest(value, from, room.peerId);
  if (!request || !enabled.get() || generation !== started) return;
  if (!(await verifySystem(request.pubkey, REQUEST_TAG, requestFields(request), request.sig))) {
    remoteDesktopTransportDebug("reject", { kind: "request", reason: "bad signature" });
    return;
  }
  if (generation !== started || !enabled.get() || lobby !== room) return;
  const now = Date.now();
  for (const [id, expires] of requestReplay) if (expires < now) requestReplay.delete(id);
  for (const [id, value] of cancelledRequests)
    if (value.expires < now) cancelledRequests.delete(id);
  if (cancelledRequests.get(`${from}:${request.id}`)?.nonce === request.nonce) return;
  if (requestReplay.has(`${from}:${request.id}`)) return;
  requestReplay.set(`${from}:${request.id}`, now + 120_000);
  if (requestReplay.size > 256) {
    const oldest = requestReplay.keys().next();
    if (!oldest.done) requestReplay.delete(oldest.value);
  }
  for (const [peer, last] of peerRequestAt) if (now - last > 120_000) peerRequestAt.delete(peer);
  if (now - (peerRequestAt.get(from) ?? 0) < 5000) return;
  peerRequestAt.set(from, now);
  if (peerRequestAt.size > 256) {
    const oldest = peerRequestAt.keys().next();
    if (!oldest.done) peerRequestAt.delete(oldest.value);
  }
  // A blocked requester hears the same "denied" a person's Deny gives.
  if (access.decide(request.pubkey, "view") === "blocked") {
    await reply(room, request, false, "", "", "denied");
    return;
  }
  if (request.invite && !invites.valid(request.invite, now)) {
    await reply(room, request, false, "", "", "expired");
    return;
  }
  if (pendingApproval || session) {
    await reply(room, request, false, "", "", "busy");
    return;
  }
  const identity = await loadOrCreate();
  if (request.pubkey === identity.nostrPubkey || generation !== started) return;
  if (cancelledRequests.get(`${from}:${request.id}`)?.nonce === request.nonce) return;
  const approval = {
    peer: from,
    id: request.id,
    nonce: request.nonce,
    abort: new AbortController(),
  };
  const isCancelled = () => approval.abort.signal.aborted;
  pendingApproval = approval;
  let approved = false;
  try {
    let stopWaiting = () => {};
    const cancelled = new Promise<null>((resolve) => {
      if (approval.abort.signal.aborted) {
        resolve(null);
        return;
      }
      const listener = () => {
        resolve(null);
      };
      approval.abort.signal.addEventListener("abort", listener, { once: true });
      stopWaiting = () => {
        approval.abort.signal.removeEventListener("abort", listener);
      };
    });
    try {
      approved =
        (await Promise.race([
          askPeer(access, {
            pubkey: request.pubkey,
            name: request.name,
            grant: "view",
            title: "Remote Desktop",
            wants: "view this Yore desktop",
            signal: approval.abort.signal,
          }),
          cancelled,
        ])) === "allow";
    } finally {
      stopWaiting();
    }
    if (isCancelled() || generation !== started || !enabled.get() || !room.joined) return;
    if (!approved || !desktopCapture()?.available()) {
      await reply(room, request, false, "", "", approved ? "unavailable" : "denied");
      return;
    }
    const sid = crypto.randomUUID();
    const secret = crypto.randomUUID() + crypto.randomUUID();
    const privateRoom = await join(sid, { app: APP, password: secret });
    if (privateRoom.peerId !== room.peerId) {
      privateRoom.leave();
      throw new Error("Remote Desktop peer identity changed during private-room join");
    }
    if (isCancelled() || generation !== started || !enabled.get()) {
      privateRoom.leave();
      return;
    }
    const current: HostedSession = {
      sid,
      requestId: request.id,
      requestNonce: request.nonce,
      peer: from,
      name: request.name,
      pubkey: request.pubkey,
      room: privateRoom,
      stopCapture: () => {},
      closed: false,
      dirty: true,
      busy: false,
      awaitingAck: 0,
      awaitingAckAt: 0,
      frame: 0,
      peerJoined: false,
      peerBound: false,
      deflateRequested: false,
      deflateTiles: false,
      bindingPending: false,
      joinTimer: null,
      healthTimer: null,
      timer: null,
      frameStartedAt: 0,
      capturePressure: initialCapturePressure(),
      ackTimer: null,
      control: false,
      controlLease: 0,
      nextControlLease: 0,
      controlFrame: 0,
      controlPending: false,
      controlApproval: null,
      controlRequestedAt: 0,
      presentedFrame: 0,
      logicalWidth: 0,
      logicalHeight: 0,
      pixelWidth: 0,
      pixelHeight: 0,
      lastPng: null,
      keyframeRequired: true,
      tileEncoder: new DesktopTileEncoder(),
      lastResyncAt: 0,
      inputCount: 0,
      lastInputSequence: 0,
      inputEpoch: Date.now(),
      acceptedInputs: 0,
      rejectedInputs: 0,
      coalescedChanges: 0,
      preferPixels: false,
      slowBitmapFrames: 0,
      lastHeartbeat: Date.now(),
    };
    const capture = desktopCapture();
    if (!capture) {
      privateRoom.leave();
      await reply(room, request, false, "", "", "unavailable");
      return;
    }
    current.stopCapture = capture.onChanged(() => {
      if (current.busy || current.awaitingAck) current.coalescedChanges++;
      current.dirty = true;
      scheduleFrame(current);
    });
    privateRoom.channel("ack").onMessage(({ from: sender, data }) => {
      if (sender !== from || !data || typeof data !== "object" || Array.isArray(data)) return;
      const payload = data as Record<string, unknown>;
      if (payload.sid !== sid || payload.frame !== current.awaitingAck) return;
      remoteDesktopFramesDebug("host-ack", {
        frame: payload.frame,
        rttMs: Math.round(performance.now() - current.awaitingAckAt),
      });
      if (current.ackTimer) clearTimeout(current.ackTimer);
      current.ackTimer = null;
      current.awaitingAck = 0;
      current.presentedFrame = payload.frame;
      scheduleFrame(current);
    });
    privateRoom.channel("resync").onMessage(({ from: sender, data }) => {
      if (sender !== from || current.closed || !current.peerJoined) return;
      if (!data || typeof data !== "object" || Array.isArray(data)) return;
      const payload = data as Record<string, unknown>;
      if (payload.sid !== sid || payload.frame !== current.presentedFrame) return;
      if (Date.now() - current.lastResyncAt < 500) return;
      current.lastResyncAt = Date.now();
      remoteDesktopFramesDebug("host-resync", {
        frame: current.frame,
        presentedFrame: current.presentedFrame,
        awaitingAck: current.awaitingAck,
      });
      if (current.ackTimer) clearTimeout(current.ackTimer);
      current.ackTimer = null;
      current.awaitingAck = 0;
      current.lastPng = null;
      current.keyframeRequired = true;
      current.presentedFrame = 0;
      if (current.control) revokeRemoteDesktopControl();
      current.dirty = true;
      scheduleFrame(current);
    });
    privateRoom.channel("ctrlreq").onMessage(({ from: sender, data }) => {
      if (
        sender !== from ||
        data !== sid ||
        current.closed ||
        !current.peerJoined ||
        current.controlPending
      )
        return;
      if (Date.now() - current.controlRequestedAt < 5000) return;
      current.controlRequestedAt = Date.now();
      if (current.control) {
        privateRoom
          .channel("grant")
          .send({ sid, control: true, lease: current.controlLease }, from);
        return;
      }
      current.controlPending = true;
      const approval = new AbortController();
      current.controlApproval = approval;
      void askPeer(access, {
        pubkey: request.pubkey,
        name: request.name,
        grant: "control",
        title: "Remote Desktop control",
        wants: "control this Yore desktop",
        denyLabel: "View Only",
        // Control without view is no grant at all: trusting one trusts both.
        trustGrants: ["view", "control"],
        signal: approval.signal,
      })
        .then((answer) => {
          if (current.closed || approval.signal.aborted) return;
          if (answer === "block") {
            closeSession(current);
            return;
          }
          const approved = answer === "allow";
          current.control = approved && !!desktopRemoteInput() && current.presentedFrame > 0;
          setRemoteDesktopControlActive(current.control);
          current.controlLease = current.control ? ++current.nextControlLease : 0;
          current.controlFrame = current.control ? current.presentedFrame : 0;
          privateRoom
            .channel("grant")
            .send({ sid, control: current.control, lease: current.controlLease }, from);
          notifyServicesChanged();
        })
        .catch((error: unknown) => {
          console.warn("[remote-desktop] control request failed", error);
        })
        .finally(() => {
          if (current.controlApproval !== approval) return;
          current.controlPending = false;
          current.controlApproval = null;
        });
    });
    privateRoom.channel("ctrlrel").onMessage(({ from: sender, data }) => {
      if (sender !== from || data !== sid || current.closed) return;
      const approval = current.controlApproval;
      current.controlApproval = null;
      current.controlPending = false;
      approval?.abort();
      revokeRemoteDesktopControl();
    });
    privateRoom.channel("input").onMessage(({ from: sender, data }) => {
      if (sender !== from) return;
      if (current.closed || !current.control || !current.presentedFrame || current.controlPending) {
        current.rejectedInputs++;
        remoteDesktopFramesDebug("host-input-reject", {
          reason: "inactive-control",
          control: current.control,
          pending: current.controlPending,
          presentedFrame: current.presentedFrame,
        });
        return;
      }
      const input = parseRemoteInput(data, sid);
      const leaseMatches =
        !!input &&
        inputMatchesControlLease(input, current.controlLease, current.controlFrame, current.frame);
      if (!input || !leaseMatches || input.seq <= current.lastInputSequence) {
        current.rejectedInputs++;
        const raw =
          data && typeof data === "object" && !Array.isArray(data)
            ? (data as Record<string, unknown>)
            : null;
        const rawSample =
          raw?.sample && typeof raw.sample === "object" && !Array.isArray(raw.sample)
            ? (raw.sample as Record<string, unknown>)
            : null;
        remoteDesktopFramesDebug("host-input-reject", {
          reason: !input ? "invalid" : !leaseMatches ? "lease-or-frame" : "sequence",
          type: input?.type ?? null,
          rawType: typeof raw?.type === "string" ? raw.type : null,
          rawPointerPhase: raw?.type === "pointer" ? rawSample?.type : null,
          rawPointerId: raw?.type === "pointer" ? rawSample?.pointerId : null,
          rawPointerButton: raw?.type === "pointer" ? rawSample?.button : null,
          frame: input?.frame ?? null,
          rawFrame: raw?.frame ?? null,
          firstFrame: current.controlFrame,
          latestFrame: current.frame,
          sequence: input?.seq ?? null,
          lastSequence: current.lastInputSequence,
        });
        return;
      }
      current.lastInputSequence = input.seq;
      current.lastHeartbeat = Date.now();
      const now = Date.now();
      if (now - current.inputEpoch >= 1000) {
        current.inputEpoch = now;
        current.inputCount = 0;
      }
      if (++current.inputCount > 240) {
        current.rejectedInputs++;
        return;
      }
      const remote = desktopRemoteInput();
      if (!remote) {
        revokeRemoteDesktopControl();
        return;
      }
      try {
        if (input.type === "pointer") remote.pointer(input.sample);
        else if (input.type === "wheel") remote.wheel(input.sample);
        else if (input.type === "key") remote.key(input.sample);
        else if (input.type === "text") remote.text(input.sample.text);
        else if (input.type === "preedit")
          remote.preedit(input.sample.text, input.sample.start, input.sample.length);
        else remote.cancelComposition();
        current.acceptedInputs++;
      } catch (error) {
        console.warn("[remote-desktop] input failed", error);
        revokeRemoteDesktopControl();
      }
    });
    privateRoom.channel("ping").onMessage(({ from: sender, data }) => {
      if (sender !== from || data !== sid || current.closed) return;
      remoteDesktopTransportDebug("host-ping", {
        bound: current.peerBound,
        joined: current.peerJoined,
      });
      if (!current.peerBound) return;
      current.lastHeartbeat = Date.now();
      privateRoom.channel("pong").send(sid, from);
      remoteDesktopTransportDebug("host-pong");
    });
    privateRoom.channel("close").onMessage(({ from: sender, data }) => {
      if (sender === from && data === sid) closeSession(current);
    });
    privateRoom.onLeave((peer) => {
      if (peer === from) closeSession(current);
    });
    privateRoom.channel("ready").onMessage(({ from: sender, data }) => {
      if (sender !== from || data !== sid || current.closed || !current.peerBound) return;
      current.peerJoined = true;
      current.lastHeartbeat = Date.now();
      if (current.joinTimer) clearTimeout(current.joinTimer);
      current.joinTimer = null;
      scheduleFrame(current);
    });
    privateRoom.channel("caps").onMessage(({ from: sender, data }) => {
      if (sender !== from || current.closed) return;
      if (!data || typeof data !== "object" || Array.isArray(data)) return;
      const caps = data as Record<string, unknown>;
      if (
        caps.sid === sid &&
        Array.isArray(caps.formats) &&
        caps.formats.length <= 8 &&
        caps.formats.every((format) => typeof format === "string" && format.length <= 32) &&
        caps.formats.includes("tiles-deflate")
      ) {
        if (current.peerBound) current.deflateTiles = true;
        else current.deflateRequested = true;
      }
    });
    privateRoom.channel("bind").onMessage(({ from: sender, data }) => {
      if (sender !== from || current.closed || current.peerBound || current.bindingPending) return;
      const binding = parseSessionBinding(data, sender, privateRoom.peerId, sid, request.nonce);
      if (!binding || binding.pubkey !== request.pubkey) return;
      current.bindingPending = true;
      void verifySystem(binding.pubkey, BINDING_TAG, bindingFields(binding), binding.sig)
        .then((valid) => {
          if (!valid)
            remoteDesktopTransportDebug("reject", { kind: "binding", reason: "bad signature" });
          if (valid && !current.closed) {
            current.peerBound = true;
            current.deflateTiles = current.deflateRequested;
          }
        })
        .catch((error: unknown) => {
          console.warn("[remote-desktop] binding failed", error);
        })
        .finally(() => {
          current.bindingPending = false;
        });
    });
    session = current;
    notifyServicesChanged();
    current.healthTimer = setInterval(() => {
      if (current.acceptedInputs || current.rejectedInputs) {
        remoteDesktopFramesDebug("host-input-counts", {
          accepted: current.acceptedInputs,
          rejected: current.rejectedInputs,
        });
        current.acceptedInputs = 0;
        current.rejectedInputs = 0;
      }
      if (
        !desktopCapture()?.available() ||
        networkState.get() !== "online" ||
        screensaverActive.get() ||
        isPageHidden()
      )
        closeSession(current);
      else if (current.control && Date.now() - current.lastHeartbeat > 3500)
        revokeRemoteDesktopControl();
    }, 1000);
    current.joinTimer = setTimeout(() => {
      closeSession(current);
    }, 30_000);
    await reply(room, request, true, sid, secret);
  } catch (error) {
    console.warn("[remote-desktop] request failed", error);
    if (session?.peer === from) closeSession();
  } finally {
    if (pendingApproval === approval) pendingApproval = null;
  }
}

async function startLobby(): Promise<void> {
  if (joining) {
    restartAfterJoin = true;
    return;
  }
  if (
    !enabled.get() ||
    isPageHidden() ||
    networkState.get() !== "online" ||
    screensaverActive.get() ||
    remoteDesktopClientActive() ||
    lobby ||
    !desktopCapture()?.available()
  )
    return;
  joining = true;
  const started = ++generation;
  try {
    const lease = await acquireRemoteDesktopLobby();
    const room = lease.room;
    if (
      !enabled.get() ||
      isPageHidden() ||
      networkState.get() !== "online" ||
      started !== generation
    ) {
      lease.release();
      return;
    }
    lobby = room;
    releaseLobby = lease.release.bind(lease);
    lobbyCleanups.push(
      room.channel("request").onMessage(({ from, data }) => {
        void accept(data, from, room, started).catch((error: unknown) => {
          console.warn("[remote-desktop] invalid request", error);
        });
      }),
      room.channel("cancel").onMessage(({ from, data }) => {
        const cancel = parseRequestCancel(data);
        if (!cancel) return;
        const key = `${from}:${cancel.id}`;
        cancelledRequests.set(key, { nonce: cancel.nonce, expires: Date.now() + 120_000 });
        if (cancelledRequests.size > 256) {
          const oldest = cancelledRequests.keys().next();
          if (!oldest.done) cancelledRequests.delete(oldest.value);
        }
        if (
          pendingApproval?.peer === from &&
          pendingApproval.id === cancel.id &&
          pendingApproval.nonce === cancel.nonce
        ) {
          pendingApproval.abort.abort();
          pendingApproval = null;
        }
        if (
          session?.peer === from &&
          session.requestId === cancel.id &&
          session.requestNonce === cancel.nonce
        )
          closeSession();
      }),
    );
    const identity = await loadOrCreate();
    if (started !== generation || !room.joined) return;
    const body: Omit<HostHello, "sig"> = {
      v: VERSION,
      name: identity.screenName || "Yore computer",
      pubkey: identity.nostrPubkey,
      peerId: room.peerId,
      ts: Date.now(),
    };
    const announce = async () => {
      if (!room.joined || started !== generation) return;
      const next = { ...body, ts: Date.now() };
      const sig = await signSystem(identity.nostrPubkey, HELLO_TAG, helloFields(next));
      if (started !== generation || lobby !== room || !enabled.get()) return;
      room.channel("hello").send({ ...next, sig });
    };
    const sendHello = () => {
      announce().catch((error: unknown) => {
        console.warn("[remote-desktop] hello failed", error);
      });
    };
    sendHello();
    const timer = setInterval(sendHello, 15_000);
    lobbyCleanups.push(() => {
      clearInterval(timer);
    }, room.onJoin(sendHello));
  } catch (error) {
    if (started === generation) stopLobby();
    throw error;
  } finally {
    joining = false;
    if (restartAfterJoin) {
      restartAfterJoin = false;
      tryStartLobby();
    }
  }
}

function tryStartLobby(): void {
  void startLobby().catch((error: unknown) => {
    console.warn("[remote-desktop] lobby failed", error);
  });
}

function stopLobby(): void {
  generation++;
  pendingApproval?.abort.abort();
  pendingApproval = null;
  invites.clear();
  cancelledRequests.clear();
  restartAfterJoin = false;
  if (lobby?.joined) lobby.channel("withdraw").send(VERSION);
  for (const cleanup of lobbyCleanups.splice(0)) cleanup();
  releaseLobby?.();
  releaseLobby = null;
  lobby = null;
  closeSession();
}

export async function start(): Promise<void> {
  if (booted) return;
  booted = true;
  registerService("remote-desktop", {
    label: "Remote Desktop",
    isActive: () => enabled.get() && !!session,
    quit: () => {
      stopRemoteDesktopSession();
    },
  });
  unsubs = [
    enabled.on(() => {
      if (enabled.get()) tryStartLobby();
      else stopLobby();
    }),
    networkState.on(() => {
      if (networkState.get() === "online") tryStartLobby();
      else stopLobby();
    }),
    screensaverActive.on(() => {
      if (screensaverActive.get()) stopLobby();
      else tryStartLobby();
    }),
    onRemoteDesktopClientActivity(() => {
      if (remoteDesktopClientActive()) stopLobby();
      else tryStartLobby();
    }),
    onVisibilityChange((hidden) => {
      if (hidden) stopLobby();
      else tryStartLobby();
    }),
    onPageHide(stopLobby),
  ];
  const capture = desktopCapture();
  if (capture)
    unsubs.push(
      capture.onChanged(() => {
        if (!capture.available()) stopLobby();
        else if (!lobby) tryStartLobby();
      }),
    );
  const availabilityTimer = setInterval(() => {
    if (
      lobby &&
      (!desktopCapture()?.available() ||
        screensaverActive.get() ||
        remoteDesktopClientActive() ||
        isPageHidden())
    )
      stopLobby();
    else if (
      !lobby &&
      enabled.get() &&
      !isPageHidden() &&
      !screensaverActive.get() &&
      !remoteDesktopClientActive() &&
      desktopCapture()?.available()
    )
      tryStartLobby();
  }, 3000);
  unsubs.push(() => {
    clearInterval(availabilityTimer);
  });
  if (enabled.get()) await startLobby();
}

export function stop(): void {
  if (!booted) return;
  booted = false;
  for (const off of unsubs.splice(0)) off();
  stopLobby();
}
