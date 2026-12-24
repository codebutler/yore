import { join, type Room } from "../../rooms.ts";
import { loadOrCreate } from "../../../system/identity/internal/keys.ts";
import { signSystem, verifySystem } from "../../../system/identity/internal/system-signature.ts";
import { networkState } from "../../../system/yorenet.ts";
import { screensaverActive } from "../../../system/screensaver/internal/active.ts";
import {
  onRemoteDesktopClientActivity,
  remoteDesktopClientActive,
} from "../../../system/remote-desktop/internal/client-activity.ts";
import {
  onClipboardCopied,
  rememberCopiedSilent,
} from "../../../system/clipboard/internal/clipboard.ts";
import { clipboardHostBound, writeClipboardText } from "../../../platform/clipboard.ts";
import { desktopCapture, type DesktopCaptureBitmap } from "../../../platform/desktop-capture.ts";
import { isPageHidden, onPageHide, onVisibilityChange } from "../../../platform/lifecycle.ts";
import { desktopImageDecoder } from "../../../platform/desktop-image.ts";
import { DesktopTileEncoder } from "../../../platform/desktop-tile-encoder.ts";
import {
  pcm16ToBytes,
  subscribeDesktopAudioTap,
  type DesktopAudioFrame,
} from "../../../platform/desktop-audio-tap.ts";
import {
  negotiateDesktopVideoCodec,
  type DesktopVideoEncoderSession,
} from "../../../platform/desktop-video-codec.ts";
import type { PeerProof } from "../../../system/yorenet/internal/peer-proof.ts";
import { onlyProven, type SessionRoom } from "../../internal/room-proof.ts";
import { acquireRemoteDesktopLobby, proveRemoteDesktopRoom } from "./lobby.ts";
import { remoteDesktopFramesDebug, remoteDesktopTransportDebug } from "./transport-debug.ts";
import {
  desktopRemoteInput,
  remoteDesktopInputActive,
  setRemoteDesktopControlActive,
  setRemoteDesktopPointerLockDelegate,
} from "../../../platform/desktop-remote-input.ts";
import {
  access,
  allowPointerLock,
  allowResize,
  audioEnabled,
  clipboardSync,
  enabled,
  maxViewers,
} from "../../../system/remote-desktop/internal/config.ts";
import type { PeerAnswer, PeerRequest } from "../../../system/yorenet/internal/peer-request.ts";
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
  MAX_CLIPBOARD_BYTES,
  CHUNK_BYTES,
  HELLO_TAG,
  REQUEST_TAG,
  DECISION_TAG,
  BINDING_TAG,
  helloFields,
  requestFields,
  decisionFields,
  parseClientCaps,
  parseClipboardMessage,
  parseDisplayResizeRequest,
  parseDismiss,
  parsePointerLockMessage,
  parseRequest,
  parseRequestCancel,
  parseRemoteInput,
  inputMatchesControlLease,
  parseSessionBinding,
  bindingFields,
  type HostCaps,
  type HostHello,
  type RemoteFeature,
  type Request,
  type Decision,
  type HostGone,
} from "./protocol.ts";

/** What a desktop asks its user meanwhile, which is not a viewer's to see: no
 *  picture is sent until it is answered. */
export interface PrivateQuestion {
  /** The number a controller has it taken away by; null when only the user
   *  may. */
  readonly question: number | null;
}

/** The desktop that is served, where it is more than its picture and its
 *  input: its user is asked there. */
export interface RemoteDesktopHostParts {
  ask(request: PeerRequest): Promise<PeerAnswer>;
  /** Who is here, or who has control, is another. */
  changed(): void;
  /** The protocol's extras this desktop has; every one when it is not said. */
  readonly features?: ReadonlySet<RemoteFeature>;
  /** The desktop's clipboard, where it is not this program's: only whoever has
   *  control has a part in it. */
  readonly clipboard?: {
    write(text: string): void;
    onCopied(listener: (text: string) => void): () => void;
  };
  /** Where a question can hold the picture back. */
  readonly waiting?: {
    get(): PrivateQuestion | null;
    onChanged(listener: () => void): () => void;
    /** Takes it away unanswered; whether it did. */
    dismiss(question: number): Promise<boolean>;
  };
}

export interface ActiveRemoteDesktopSession {
  readonly sid: string;
  readonly peer: string;
  readonly name: string;
  readonly pubkey: string;
  readonly control: boolean;
}

interface HostedSession {
  readonly sid: string;
  readonly requestId: string;
  readonly requestNonce: string;
  readonly peer: string;
  readonly name: string;
  readonly pubkey: string;
  readonly room: SessionRoom;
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
  requestedFeatures: Set<string>;
  features: Set<string>;
  requestedCodecs: string[];
  videoCodecName: string | null;
  videoEncoder: DesktopVideoEncoderSession | null;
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
  rearmControlOnAck: boolean;
  rearmFrame: number;
  presentedFrame: number;
  logicalWidth: number;
  logicalHeight: number;
  pixelWidth: number;
  pixelHeight: number;
  lastPng: Uint8Array | null;
  /** The number of the picture the tile encoder has; 0 for none. */
  encodedRevision: number;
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
  clipboardSendSeq: number;
  lastClipboardSeq: number;
  clipboardEpoch: number;
  clipboardCount: number;
  lastResizeSeq: number;
  lastResizeAt: number;
  lastDismissAt: number;
  pointerLocked: boolean;
  pointerLockCallback: ((locked: boolean) => void) | null;
  audioSeq: number;
  audioSending: boolean;
}

let host: RemoteDesktopHostParts | null = null;
let lobby: Room | null = null;
let lobbyProof: PeerProof | null = null;
let releaseLobby: (() => void) | null = null;
let lobbyCleanups: Array<() => void> = [];
const sessions = new Map<string, HostedSession>();
let stopSharedCapture: (() => void) | null = null;
let stopSharedClipboard: (() => void) | null = null;
let stopSharedAudio: (() => void) | null = null;
let resizedDuringSharing = false;
let pendingControlledResize: {
  readonly sid: string;
  readonly width: number;
  readonly height: number;
} | null = null;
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

function controllingSession(): HostedSession | null {
  for (const current of sessions.values()) {
    if (!current.closed && current.control) return current;
  }
  return null;
}

export function activeRemoteDesktopSessions(): readonly ActiveRemoteDesktopSession[] {
  const active: ActiveRemoteDesktopSession[] = [];
  for (const current of sessions.values()) {
    if (!current.closed)
      active.push({
        sid: current.sid,
        peer: current.peer,
        name: current.name,
        pubkey: current.pubkey,
        control: current.control,
      });
  }
  return active;
}

export function activeRemoteDesktopSession(): {
  readonly peer: string;
  readonly name: string;
  readonly pubkey: string;
  readonly control: boolean;
} | null {
  const controller = controllingSession();
  const chosen = controller ?? sessions.values().next().value ?? null;
  return chosen && !chosen.closed
    ? { peer: chosen.peer, name: chosen.name, pubkey: chosen.pubkey, control: chosen.control }
    : null;
}

/** Of what a viewer asked for, what this desktop has. */
function admittedFeatures(asked: Iterable<string>): Set<string> {
  const has: ReadonlySet<string> | undefined = host?.features;
  const admitted = new Set(asked);
  if (has) for (const feature of admitted) if (!has.has(feature)) admitted.delete(feature);
  return admitted;
}

/** Says why no picture comes, and once it does again. */
function sendWaiting(current: HostedSession, refused = false): void {
  if (current.closed || !current.peerBound || !current.features.has("private")) return;
  const waits = host?.waiting?.get() ?? null;
  current.room.channel("private").send(
    {
      v: VERSION,
      sid: current.sid,
      waits: waits !== null,
      question: waits?.question ?? null,
      refused,
    },
    current.peer,
  );
}

function hostCapsFor(current: HostedSession): HostCaps {
  const capture = desktopCapture();
  const viewerCount = Math.max(1, sessions.size);
  const max = Math.max(viewerCount, maxViewers.get());
  return {
    v: VERSION,
    sid: current.sid,
    clipboard: current.features.has("clipboard") ? clipboardSync.get() : "off",
    resize:
      current.features.has("resize") &&
      allowResize.get() &&
      capture?.supportsResize === true &&
      typeof capture.resize === "function",
    pointerLock: current.features.has("pointer-lock") && allowPointerLock.get(),
    audio: current.features.has("audio") && audioEnabled.get(),
    videoCodec: current.videoCodecName,
    viewers: viewerCount,
    maxViewers: max,
  };
}

function sendHostCaps(current: HostedSession): void {
  if (current.closed || !current.peerBound) return;
  current.room.channel("caps").send({ ...hostCapsFor(current) }, current.peer);
}

function broadcastHostCaps(): void {
  for (const current of sessions.values()) sendHostCaps(current);
}

function applyNegotiatedCodec(current: HostedSession): void {
  const nextCodec = current.features.has("video")
    ? negotiateDesktopVideoCodec(current.requestedCodecs)
    : null;
  const nextName = nextCodec?.name ?? null;
  if (nextName === current.videoCodecName) return;
  current.videoEncoder?.close();
  current.videoEncoder = null;
  current.videoCodecName = null;
  if (nextCodec) {
    try {
      const encoder = nextCodec.createEncoder();
      if (encoder) {
        current.videoEncoder = encoder;
        current.videoCodecName = nextCodec.name;
      }
    } catch (error) {
      console.warn("[remote-desktop] video encoder init failed; falling back to tiles", error);
    }
  }
}

function clearPointerLockForSession(current: HostedSession, notifyViewer: boolean): void {
  const callback = current.pointerLockCallback;
  const wasLocked = current.pointerLocked;
  current.pointerLockCallback = null;
  current.pointerLocked = false;
  if (notifyViewer && !current.closed && current.features.has("pointer-lock")) {
    current.room
      .channel("ptrlock")
      .send(
        { v: VERSION, sid: current.sid, lease: current.controlLease, locked: false },
        current.peer,
      );
  }
  if (wasLocked && callback) {
    try {
      callback(false);
    } catch (error) {
      console.warn("[remote-desktop] pointer-lock release callback failed", error);
    }
  }
}

function syncPointerLockDelegate(): void {
  const controller = controllingSession();
  if (!controller || !allowPointerLock.get() || !controller.features.has("pointer-lock")) {
    setRemoteDesktopPointerLockDelegate(null);
    return;
  }
  setRemoteDesktopPointerLockDelegate({
    request(onState) {
      if (controller.closed || !controller.control || !allowPointerLock.get()) {
        onState(false);
        return;
      }
      controller.pointerLockCallback = onState;
      controller.room
        .channel("ptrlock")
        .send(
          { v: VERSION, sid: controller.sid, lease: controller.controlLease, locked: true },
          controller.peer,
        );
    },
    exit() {
      clearPointerLockForSession(controller, true);
    },
  });
}

function broadcastClipboard(text: string, excludeSid?: string): void {
  if (!text || new TextEncoder().encode(text).length > MAX_CLIPBOARD_BYTES) return;
  for (const current of sessions.values()) {
    if (
      current.closed ||
      !current.peerBound ||
      !current.peerJoined ||
      !current.features.has("clipboard") ||
      (host?.clipboard && !current.control) ||
      current.sid === excludeSid
    )
      continue;
    current.room.channel("clip").send(
      {
        v: VERSION,
        sid: current.sid,
        seq: ++current.clipboardSendSeq,
        text,
      },
      current.peer,
    );
  }
}

function fanOutAudioFrame(frame: DesktopAudioFrame): void {
  if (!audioEnabled.get() || sessions.size === 0) return;
  let bytes: Uint8Array | null = null;
  for (const current of sessions.values()) {
    if (
      current.closed ||
      !current.peerBound ||
      !current.peerJoined ||
      !current.features.has("audio") ||
      current.audioSending
    )
      continue;
    bytes ??= pcm16ToBytes(frame.pcm16);
    current.audioSending = true;
    const seq = ++current.audioSeq;
    void current.room
      .byteChannel("audio")
      .sendAwait(bytes, current.peer, {
        v: VERSION,
        sid: current.sid,
        seq,
        sampleRate: frame.sampleRate,
        channels: frame.channels,
        frames: frame.frames,
        format: "pcm16",
      })
      .catch(() => {})
      .finally(() => {
        current.audioSending = false;
      });
  }
}

function syncAudioTapSubscription(): void {
  const needed = sessions.size > 0 && audioEnabled.get();
  if (needed && !stopSharedAudio) {
    stopSharedAudio = subscribeDesktopAudioTap(fanOutAudioFrame);
  } else if (!needed && stopSharedAudio) {
    stopSharedAudio();
    stopSharedAudio = null;
  }
}

function ensureSharedSubscriptions(): void {
  const capture = desktopCapture();
  if (!stopSharedCapture && capture) {
    stopSharedCapture = capture.onChanged(() => {
      for (const current of sessions.values()) {
        if (current.closed) continue;
        if (current.busy || current.awaitingAck) current.coalescedChanges++;
        current.dirty = true;
        scheduleFrame(current);
      }
    });
  }
  if (!stopSharedClipboard) {
    const copied = (text: string) => {
      const mode = clipboardSync.get();
      if (mode === "host-to-client" || mode === "bidirectional") broadcastClipboard(text);
    };
    stopSharedClipboard = host?.clipboard
      ? host.clipboard.onCopied(copied)
      : onClipboardCopied(copied);
  }
  syncAudioTapSubscription();
}

function releaseSharedSubscriptionsIfEmpty(): void {
  if (sessions.size > 0) return;
  stopSharedCapture?.();
  stopSharedCapture = null;
  stopSharedClipboard?.();
  stopSharedClipboard = null;
  stopSharedAudio?.();
  stopSharedAudio = null;
  pendingControlledResize = null;
  if (resizedDuringSharing) {
    resizedDuringSharing = false;
    void Promise.resolve(desktopCapture()?.resetDisplay?.()).catch((error: unknown) => {
      console.warn("[remote-desktop] virtual display reset failed", error);
    });
  }
}

function revokeSessionControl(
  target: HostedSession,
  options?: { readonly keepPendingRearm?: boolean },
): void {
  if (!options?.keepPendingRearm) {
    target.rearmControlOnAck = false;
    target.rearmFrame = 0;
  }
  if (!target.control) return;
  clearPointerLockForSession(target, true);
  target.control = false;
  target.controlLease = 0;
  target.controlFrame = 0;
  setRemoteDesktopPointerLockDelegate(null);
  try {
    desktopRemoteInput()?.cancel();
  } catch (error) {
    console.warn("[remote-desktop] input cleanup failed", error);
  }
  setRemoteDesktopControlActive(controllingSession() !== null);
  if (!target.closed)
    target.room.channel("grant").send({ sid: target.sid, control: false, lease: 0 }, target.peer);
  host?.changed();
}

function grantSessionControl(target: HostedSession): boolean {
  if (target.closed || !desktopRemoteInput() || target.presentedFrame <= 0) return false;
  // Single-controller invariant: revoke any prior controller before granting.
  const previous = controllingSession();
  if (previous && previous !== target) revokeSessionControl(previous);
  // Clear any pending rearm on other sessions when control explicitly changes hands.
  for (const other of sessions.values()) {
    if (other !== target) {
      other.rearmControlOnAck = false;
      other.rearmFrame = 0;
    }
  }
  target.control = true;
  target.controlLease = ++target.nextControlLease;
  target.controlFrame = target.presentedFrame;
  target.rearmControlOnAck = false;
  target.rearmFrame = 0;
  setRemoteDesktopControlActive(true);
  syncPointerLockDelegate();
  target.room
    .channel("grant")
    .send({ sid: target.sid, control: true, lease: target.controlLease }, target.peer);
  host?.changed();
  return true;
}

/** Ends a visit; the visitor is told `why` when nobody there ended it. */
function closeSession(expected: HostedSession | null, why?: HostGone): void {
  if (!expected || expected.closed) return;
  expected.closed = true;
  expected.controlApproval?.abort();
  expected.controlApproval = null;
  expected.rearmControlOnAck = false;
  expected.rearmFrame = 0;
  expected.tileEncoder.close();
  expected.videoEncoder?.close();
  expected.videoEncoder = null;
  if (expected.control) {
    clearPointerLockForSession(expected, false);
    expected.control = false;
    expected.controlLease = 0;
    expected.controlFrame = 0;
    setRemoteDesktopPointerLockDelegate(null);
    try {
      desktopRemoteInput()?.cancel();
    } catch (error) {
      console.warn("[remote-desktop] input cleanup failed", error);
    }
  }
  sessions.delete(expected.sid);
  if (pendingControlledResize?.sid === expected.sid) pendingControlledResize = null;
  setRemoteDesktopControlActive(controllingSession() !== null);
  if (expected.joinTimer) clearTimeout(expected.joinTimer);
  if (expected.healthTimer) clearInterval(expected.healthTimer);
  if (expected.timer) clearTimeout(expected.timer);
  if (expected.ackTimer) clearTimeout(expected.ackTimer);
  if (why)
    expected.room.channel("close").send({ v: VERSION, sid: expected.sid, why }, expected.peer);
  expected.room.channel("close").send(expected.sid, expected.peer);
  expected.room.leave();
  releaseSharedSubscriptionsIfEmpty();
  if (sessions.size > 0) broadcastHostCaps();
  host?.changed();
}

function closeAllSessions(): void {
  for (const current of Array.from(sessions.values())) closeSession(current);
}

export function stopRemoteDesktopSession(sid?: string): void {
  if (remoteDesktopInputActive()) return;
  if (sid !== undefined) {
    closeSession(sessions.get(sid) ?? null);
    return;
  }
  closeAllSessions();
}

export function revokeRemoteDesktopControl(sid?: string): void {
  if (remoteDesktopInputActive()) return;
  if (sid !== undefined) {
    const target = sessions.get(sid);
    if (target) revokeSessionControl(target);
    return;
  }
  for (const current of sessions.values()) {
    current.rearmControlOnAck = false;
    current.rearmFrame = 0;
  }
  const controller = controllingSession();
  if (controller) revokeSessionControl(controller);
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
        closeSession(current, desktopCapture()?.available() ? "failed" : "away");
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
    closeSession(current, "away");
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
      preferPixels: current.preferPixels || current.videoEncoder !== null,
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
    let rearmOnThisFrame = false;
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
        // authorize input against the new desktop geometry. If this resize was
        // requested by the active controller, invalidate the old lease now and
        // re-arm a fresh lease generation once this new geometry frame is ACKed.
        if (current.control) {
          const isSelfResize =
            pendingControlledResize?.sid === current.sid &&
            pendingControlledResize.width === image.logicalWidth &&
            pendingControlledResize.height === image.logicalHeight;
          if (isSelfResize) {
            pendingControlledResize = null;
            rearmOnThisFrame = true;
            revokeSessionControl(current, { keepPendingRearm: true });
            current.rearmControlOnAck = true;
          } else {
            revokeSessionControl(current);
          }
        }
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

    // Optional negotiated video codec hook (falls back seamlessly to tiles/PNG).
    if (current.videoEncoder && current.videoCodecName && pixels) {
      try {
        const videoEncoded = await current.videoEncoder.encode(pixels, current.keyframeRequired);
        if (isClosed()) return;
        if (
          videoEncoded &&
          videoEncoded.bytes.length > 0 &&
          videoEncoded.bytes.length <= MAX_IMAGE_BYTES &&
          (videoEncoded.keyframe || current.frame > 0)
        ) {
          const base = videoEncoded.keyframe ? 0 : current.frame;
          const processingMs = updateCapturePressure(
            current,
            capture.supportsScale === true,
            started,
          );
          current.lastPng = null;
          current.keyframeRequired = false;
          const frame = ++current.frame;
          if (rearmOnThisFrame) current.rearmFrame = frame;
          const parts = Math.ceil(videoEncoded.bytes.length / CHUNK_BYTES);
          current.awaitingAck = frame;
          current.awaitingAckAt = performance.now();
          current.ackTimer = setTimeout(() => {
            closeSession(current);
          }, 30_000);
          remoteDesktopFramesDebug("host-frame", {
            frame,
            encoding: "video",
            codec: current.videoCodecName,
            keyframe: videoEncoded.keyframe,
            width: image.width,
            height: image.height,
            logicalWidth: image.logicalWidth,
            logicalHeight: image.logicalHeight,
            bytes: videoEncoded.bytes.length,
            parts,
            processingMs: Math.round(processingMs),
            captureMs: Math.round(capturedAt - started),
            coalescedChanges: current.coalescedChanges,
            captureBackend: capture.backend ?? "unknown",
            scale: capturedScale,
          });
          current.coalescedChanges = 0;
          const chunks = current.room.byteChannel("pixels");
          for (let part = 0; part < parts; part++) {
            if (isClosed()) return;
            const bytes = videoEncoded.bytes.subarray(part * CHUNK_BYTES, (part + 1) * CHUNK_BYTES);
            await chunks.sendAwait(bytes, current.peer, {
              v: VERSION,
              sid: current.sid,
              frame,
              encoding: "video",
              codec: current.videoCodecName,
              keyframe: videoEncoded.keyframe,
              base,
              part,
              parts,
              length: videoEncoded.bytes.length,
              width: image.width,
              height: image.height,
              logicalWidth: image.logicalWidth,
              logicalHeight: image.logicalHeight,
            });
          }
          return;
        }
      } catch (error) {
        console.warn("[remote-desktop] video encoder failed; falling back to tiles", error);
      }
    }

    let tiles: Uint8Array | null;
    if (bitmap) tiles = await current.tileEncoder.encodeBitmap(bitmap, current.deflateTiles);
    else {
      if (!pixels) throw new Error("Desktop frame has no pixel source");
      const parts = current.encodedRevision
        ? (image.changedSince?.(current.encodedRevision) ?? null)
        : null;
      current.encodedRevision = image.revision ?? 0;
      tiles = await current.tileEncoder.encode(pixels, current.deflateTiles, parts);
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
    if (rearmOnThisFrame) current.rearmFrame = frame;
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

function hasActivePeer(peerId: string): boolean {
  for (const current of sessions.values()) {
    if (!current.closed && current.peer === peerId) return true;
  }
  return false;
}

const ask = (request: PeerRequest): Promise<PeerAnswer> =>
  host ? host.ask(request) : Promise.resolve("deny");

async function accept(value: unknown, from: string, room: Room, started: number): Promise<void> {
  const request = parseRequest(value, from, room.peerId);
  if (!request || !enabled.get() || generation !== started) return;
  if (!(await verifySystem(request.pubkey, REQUEST_TAG, requestFields(request), request.sig))) {
    remoteDesktopTransportDebug("reject", { kind: "request", reason: "bad signature" });
    return;
  }
  if (generation !== started || !enabled.get() || lobby !== room) return;
  // Signed by the key's owner is not sent by it: that is what the proof says.
  const proven = (await lobbyProof?.whenProven(from)) === request.pubkey;
  if (generation !== started || !enabled.get()) return;
  if (!proven) {
    remoteDesktopTransportDebug("reject", { kind: "request", reason: "not proven" });
    await reply(room, request, false, "", "", "denied");
    return;
  }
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
  if (pendingApproval || sessions.size >= maxViewers.get() || hasActivePeer(from)) {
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
  let createdSession: HostedSession | null = null;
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
          ask({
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
    if (sessions.size >= maxViewers.get() || hasActivePeer(from)) {
      await reply(room, request, false, "", "", "busy");
      return;
    }
    const sid = crypto.randomUUID();
    const secret = crypto.randomUUID() + crypto.randomUUID();
    // The person may have thought about it for long.
    if (lobbyProof?.keyOf(from) !== request.pubkey) return;
    const joined = await join(sid, { app: APP, password: secret });
    const privateRoom = onlyProven(
      joined,
      proveRemoteDesktopRoom(joined, sid),
      from,
      request.pubkey,
      () => {
        closeSession(sessions.get(sid) ?? null);
      },
    );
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
      requestedFeatures: new Set(),
      features: new Set(),
      requestedCodecs: [],
      videoCodecName: null,
      videoEncoder: null,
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
      rearmControlOnAck: false,
      rearmFrame: 0,
      presentedFrame: 0,
      logicalWidth: 0,
      logicalHeight: 0,
      pixelWidth: 0,
      pixelHeight: 0,
      lastPng: null,
      encodedRevision: 0,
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
      clipboardSendSeq: 0,
      lastClipboardSeq: 0,
      clipboardEpoch: Date.now(),
      clipboardCount: 0,
      lastResizeSeq: 0,
      lastResizeAt: 0,
      lastDismissAt: 0,
      pointerLocked: false,
      pointerLockCallback: null,
      audioSeq: 0,
      audioSending: false,
    };
    const capture = desktopCapture();
    if (!capture) {
      privateRoom.leave();
      await reply(room, request, false, "", "", "unavailable");
      return;
    }
    createdSession = current;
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
      if (
        current.rearmControlOnAck &&
        current.rearmFrame > 0 &&
        payload.frame >= current.rearmFrame &&
        !controllingSession()
      ) {
        grantSessionControl(current);
      }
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
      if (current.control) revokeSessionControl(current);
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
      void ask({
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
          const approvedControl = answer === "allow";
          if (!approvedControl || !grantSessionControl(current)) {
            privateRoom.channel("grant").send({ sid, control: false, lease: 0 }, from);
          }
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
      revokeSessionControl(current);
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
        revokeSessionControl(current);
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
        revokeSessionControl(current);
      }
    });
    privateRoom.channel("clip").onMessage(({ from: sender, data }) => {
      if (sender !== from || current.closed || !current.peerBound || !current.peerJoined) return;
      if (!current.control || !current.features.has("clipboard")) return;
      const mode = clipboardSync.get();
      if (mode !== "client-to-host" && mode !== "bidirectional") return;
      const message = parseClipboardMessage(data, sid);
      if (!message || message.seq <= current.lastClipboardSeq) return;
      const now = Date.now();
      if (now - current.clipboardEpoch >= 1000) {
        current.clipboardEpoch = now;
        current.clipboardCount = 0;
      }
      if (++current.clipboardCount > 10) return;
      current.lastClipboardSeq = message.seq;
      current.lastHeartbeat = now;
      remoteDesktopFramesDebug("host-clip-in", {
        seq: message.seq,
        bytes: new TextEncoder().encode(message.text).length,
      });
      if (host?.clipboard) host.clipboard.write(message.text);
      else rememberCopiedSilent(message.text);
      if (!host?.clipboard && clipboardHostBound()) {
        void writeClipboardText(message.text).catch((error: unknown) => {
          console.warn("[remote-desktop] remote clipboard write failed", error);
        });
      }
      if (mode === "bidirectional") broadcastClipboard(message.text, current.sid);
    });
    privateRoom.channel("resize").onMessage(({ from: sender, data }) => {
      if (sender !== from || current.closed || !current.peerBound || !current.peerJoined) return;
      const req = parseDisplayResizeRequest(data, sid);
      if (!req) return;
      if (req.seq <= current.lastResizeSeq) return;
      current.lastResizeSeq = req.seq;
      const sendResult = (
        accepted: boolean,
        width: number,
        height: number,
        reason?: "unsupported" | "denied" | "rate-limited" | "invalid",
      ) => {
        if (current.closed) return;
        privateRoom.channel("resize").send(
          {
            v: VERSION,
            sid,
            seq: req.seq,
            accepted,
            width,
            height,
            ...(reason ? { reason } : {}),
          },
          from,
        );
      };
      if (!current.control || current.controlLease !== req.lease || !allowResize.get()) {
        sendResult(false, current.logicalWidth, current.logicalHeight, "denied");
        return;
      }
      const liveCapture = desktopCapture();
      if (!liveCapture?.supportsResize || typeof liveCapture.resize !== "function") {
        sendResult(false, current.logicalWidth, current.logicalHeight, "unsupported");
        return;
      }
      const now = Date.now();
      if (now - current.lastResizeAt < 500) {
        sendResult(false, current.logicalWidth, current.logicalHeight, "rate-limited");
        return;
      }
      current.lastResizeAt = now;
      current.lastHeartbeat = now;
      pendingControlledResize = { sid: current.sid, width: req.width, height: req.height };
      void Promise.resolve(liveCapture.resize(req.width, req.height))
        .then((applied) => {
          if (current.closed) return;
          if (!applied) {
            if (pendingControlledResize?.sid === current.sid) pendingControlledResize = null;
            sendResult(false, current.logicalWidth, current.logicalHeight, "unsupported");
            return;
          }
          resizedDuringSharing = true;
          sendResult(true, req.width, req.height);
          for (const active of sessions.values()) {
            if (active.closed) continue;
            active.dirty = true;
            scheduleFrame(active);
          }
        })
        .catch((error: unknown) => {
          console.warn("[remote-desktop] virtual display resize failed", error);
          if (pendingControlledResize?.sid === current.sid) pendingControlledResize = null;
          sendResult(false, current.logicalWidth, current.logicalHeight, "unsupported");
        });
    });
    privateRoom.channel("ptrlock").onMessage(({ from: sender, data }) => {
      if (sender !== from || current.closed || !current.peerBound || !current.control) return;
      if (!allowPointerLock.get() || !current.features.has("pointer-lock")) return;
      const msg = parsePointerLockMessage(data, sid);
      if (!msg || msg.lease !== current.controlLease) return;
      current.lastHeartbeat = Date.now();
      current.pointerLocked = msg.locked;
      const callback = current.pointerLockCallback;
      if (!msg.locked) current.pointerLockCallback = null;
      if (callback) {
        try {
          callback(msg.locked);
        } catch (error) {
          console.warn("[remote-desktop] pointer-lock state callback failed", error);
        }
      }
    });
    privateRoom.channel("private").onMessage(({ from: sender, data }) => {
      if (sender !== from || current.closed || !current.control) return;
      const dismiss = parseDismiss(data, sid);
      if (!dismiss || dismiss.lease !== current.controlLease || !host?.waiting) return;
      const now = Date.now();
      if (now - current.lastDismissAt < 500) return;
      current.lastDismissAt = now;
      current.lastHeartbeat = now;
      void host.waiting
        .dismiss(dismiss.question)
        .then((done) => {
          if (!done) sendWaiting(current, true);
        })
        .catch((error: unknown) => {
          console.warn("[remote-desktop] a question was not taken away", error);
        });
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
      sendHostCaps(current);
      if (host?.waiting?.get()) sendWaiting(current);
      scheduleFrame(current);
    });
    privateRoom.channel("caps").onMessage(({ from: sender, data }) => {
      if (sender !== from || current.closed) return;
      const parsed = parseClientCaps(data, sid);
      if (!parsed) return;
      const wantsDeflate = parsed.formats.includes("tiles-deflate");
      if (current.peerBound) {
        current.deflateTiles = wantsDeflate;
        current.features = admittedFeatures(parsed.features);
        current.requestedCodecs = [...parsed.codecs];
        applyNegotiatedCodec(current);
        if (current.control) syncPointerLockDelegate();
        sendHostCaps(current);
      } else {
        current.deflateRequested = wantsDeflate;
        current.requestedFeatures = admittedFeatures(parsed.features);
        current.requestedCodecs = [...parsed.codecs];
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
            current.features = new Set(current.requestedFeatures);
            applyNegotiatedCodec(current);
            sendHostCaps(current);
          }
        })
        .catch((error: unknown) => {
          console.warn("[remote-desktop] binding failed", error);
        })
        .finally(() => {
          current.bindingPending = false;
        });
    });
    sessions.set(sid, current);
    ensureSharedSubscriptions();
    broadcastHostCaps();
    host?.changed();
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
        closeSession(current, "away");
      else if (current.control && Date.now() - current.lastHeartbeat > 3500)
        revokeSessionControl(current);
    }, 1000);
    current.joinTimer = setTimeout(() => {
      closeSession(current);
    }, 30_000);
    await reply(room, request, true, sid, secret);
  } catch (error) {
    console.warn("[remote-desktop] request failed", error);
    if (createdSession) closeSession(createdSession);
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
    lobbyProof = lease.proof;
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
        for (const active of Array.from(sessions.values())) {
          if (
            active.peer === from &&
            active.requestId === cancel.id &&
            active.requestNonce === cancel.nonce
          )
            closeSession(active);
        }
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
  lobbyProof = null;
  closeAllSessions();
}

export async function start(parts: RemoteDesktopHostParts): Promise<void> {
  if (booted) return;
  booted = true;
  host = parts;
  unsubs = [
    enabled.on(() => {
      if (enabled.get()) tryStartLobby();
      else stopLobby();
    }),
    clipboardSync.on(broadcastHostCaps),
    allowResize.on(broadcastHostCaps),
    maxViewers.on(broadcastHostCaps),
    audioEnabled.on(() => {
      syncAudioTapSubscription();
      broadcastHostCaps();
    }),
    allowPointerLock.on(() => {
      if (!allowPointerLock.get()) {
        const controller = controllingSession();
        if (controller) clearPointerLockForSession(controller, true);
      }
      syncPointerLockDelegate();
      broadcastHostCaps();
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
  if (parts.waiting)
    unsubs.push(
      parts.waiting.onChanged(() => {
        for (const current of sessions.values()) sendWaiting(current);
      }),
    );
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
  host = null;
}
