/** Remote Desktop v3's bounded, canonical wire values. */
import type {
  DesktopKeySample,
  DesktopPointerSample,
  DesktopWheelSample,
} from "../../../platform/desktop-input-routing.ts";
export const APP = "yore-remote";
export const LOBBY = "desktop";
export const VERSION = 3;
export const HELLO_TAG = "yore-remote-hello-v3";
export const REQUEST_TAG = "yore-remote-request-v3";
export const DECISION_TAG = "yore-remote-decision-v3";
export const BINDING_TAG = "yore-remote-session-bind-v3";
export const MAX_IMAGE_BYTES = 36 * 1024 * 1024;
export const CHUNK_BYTES = 16 * 1024;
export const MAX_PARTS = Math.ceil(MAX_IMAGE_BYTES / CHUNK_BYTES);
export const MAX_PIXELS = 8 * 1024 * 1024;
export const MAX_CLIPBOARD_BYTES = 64 * 1024;
export const MIN_DISPLAY_WIDTH = 320;
export const MIN_DISPLAY_HEIGHT = 240;
export const MAX_DISPLAY_WIDTH = 4096;
export const MAX_DISPLAY_HEIGHT = 4096;
export const MAX_AUDIO_FRAMES = 4096;
export const MIN_AUDIO_RATE = 8000;
export const MAX_AUDIO_RATE = 48000;
export const MAX_VIEWERS_WIRE = 8;
export const CODEC_NAME = /^[a-z0-9][a-z0-9-]{0,23}$/;
export const PUBKEY = /^[0-9a-f]{64}$/;
export const SIGNATURE = /^[0-9a-f]{128}$/;
const ID = /^[a-zA-Z0-9_-]{8,128}$/;
const FEATURE_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

export interface HostHello {
  readonly v: typeof VERSION;
  readonly name: string;
  readonly pubkey: string;
  readonly peerId: string;
  readonly ts: number;
  readonly sig: string;
}

export interface Request {
  readonly v: typeof VERSION;
  readonly id: string;
  readonly nonce: string;
  readonly from: string;
  readonly to: string;
  readonly pubkey: string;
  readonly name: string;
  readonly invite?: string;
  readonly sig: string;
}

export interface RequestCancel {
  readonly v: typeof VERSION;
  readonly id: string;
  readonly nonce: string;
}

export interface Decision {
  readonly v: typeof VERSION;
  readonly id: string;
  readonly nonce: string;
  readonly from: string;
  readonly to: string;
  readonly pubkey: string;
  readonly ok: boolean;
  readonly reason: "" | "denied" | "busy" | "unavailable" | "expired";
  readonly sid: string;
  readonly secret: string;
  readonly sig: string;
}

export interface SessionBinding {
  readonly v: typeof VERSION;
  readonly sid: string;
  readonly nonce: string;
  readonly from: string;
  readonly to: string;
  readonly pubkey: string;
  readonly sig: string;
}

export interface FrameMeta {
  readonly v: typeof VERSION;
  readonly sid: string;
  readonly frame: number;
  readonly encoding: "png" | "tiles" | "tiles-deflate" | "video";
  readonly base: number;
  readonly part: number;
  readonly parts: number;
  readonly length: number;
  readonly width: number;
  readonly height: number;
  readonly logicalWidth: number;
  readonly logicalHeight: number;
  readonly codec?: string;
  readonly keyframe?: boolean;
}

/** `private`: hears why no picture comes while the host asks its user
 *  something that is not a viewer's to see. */
export type RemoteFeature =
  | "clipboard"
  | "resize"
  | "pointer-lock"
  | "audio"
  | "video"
  | "private";

export interface ClientCaps {
  readonly sid: string;
  readonly formats: readonly string[];
  readonly features: readonly string[];
  readonly codecs: readonly string[];
}

export interface HostCaps {
  readonly v: typeof VERSION;
  readonly sid: string;
  readonly clipboard: "off" | "host-to-client" | "client-to-host" | "bidirectional";
  readonly resize: boolean;
  readonly pointerLock: boolean;
  readonly audio: boolean;
  readonly videoCodec: string | null;
  readonly viewers: number;
  readonly maxViewers: number;
}

/** The host's side of `private`. */
export interface HostWaits {
  readonly waits: boolean;
  /** The number a controller has the question taken away by; null when only
   *  the user there may. */
  readonly question: number | null;
  /** It was not taken away just now. */
  readonly refused: boolean;
}

/** The controller's: it wants the question taken away, unanswered. */
export interface Dismiss {
  readonly lease: number;
  readonly question: number;
}

/** Why a visit ends that nobody ended: the desktop cannot be seen now, or a
 *  picture of it could not be sent. */
export type HostGone = "away" | "failed";

export interface ClipboardMessage {
  readonly v: typeof VERSION;
  readonly sid: string;
  readonly seq: number;
  readonly text: string;
}

export interface DisplayResizeRequest {
  readonly v: typeof VERSION;
  readonly sid: string;
  readonly seq: number;
  readonly lease: number;
  readonly width: number;
  readonly height: number;
}

export interface DisplayResizeResult {
  readonly v: typeof VERSION;
  readonly sid: string;
  readonly seq: number;
  readonly accepted: boolean;
  readonly width: number;
  readonly height: number;
  readonly reason?: "unsupported" | "denied" | "rate-limited" | "invalid";
}

export interface PointerLockMessage {
  readonly v: typeof VERSION;
  readonly sid: string;
  readonly lease: number;
  readonly locked: boolean;
}

export interface AudioFrameMeta {
  readonly v: typeof VERSION;
  readonly sid: string;
  readonly seq: number;
  readonly sampleRate: number;
  readonly channels: 1 | 2;
  readonly frames: number;
  readonly format: "pcm16";
}

export type RemoteInput = {
  readonly sid: string;
  readonly frame: number;
  readonly seq: number;
  readonly lease: number;
} & (
  | { readonly type: "pointer"; readonly sample: DesktopPointerSample }
  | { readonly type: "wheel"; readonly sample: DesktopWheelSample }
  | { readonly type: "key"; readonly sample: DesktopKeySample }
  | { readonly type: "text"; readonly sample: { readonly text: string } }
  | {
      readonly type: "preedit";
      readonly sample: { readonly text: string; readonly start: number; readonly length: number };
    }
  | { readonly type: "cancel-composition"; readonly sample: Record<string, never> }
);

/** A control grant is bound to display geometry, not the timing of frame ACKs.
 * Its caller invalidates the lease when geometry changes or control is revoked. */
export function inputMatchesControlLease(
  input: RemoteInput,
  lease: number,
  firstFrame: number,
  latestFrame: number,
): boolean {
  return (
    lease > 0 && input.lease === lease && input.frame >= firstFrame && input.frame <= latestFrame
  );
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function mods(
  value: unknown,
): value is { shift: boolean; alt: boolean; ctrl: boolean; meta: boolean } {
  return (
    record(value) &&
    ["shift", "alt", "ctrl", "meta"].every((key) => typeof value[key] === "boolean")
  );
}

/** Parse untrusted control traffic before it reaches a renderer or router. */
/** Control characters but a tab and a line's end. */
const CONTROL = /[^\P{Cc}\t\n]/gu;

export function parseRemoteInput(value: unknown, sid: string): RemoteInput | null {
  if (
    !record(value) ||
    value.sid !== sid ||
    !Number.isSafeInteger(value.frame) ||
    (value.frame as number) < 1 ||
    !Number.isSafeInteger(value.seq) ||
    (value.seq as number) < 1 ||
    !Number.isSafeInteger(value.lease) ||
    (value.lease as number) < 1 ||
    !record(value.sample)
  )
    return null;
  const sample = value.sample;
  const envelope = {
    sid,
    frame: value.frame as number,
    seq: value.seq as number,
    lease: value.lease as number,
  };
  if (value.type === "text") {
    if (typeof sample.text !== "string" || new TextEncoder().encode(sample.text).length > 4096)
      return null;
    // What no text has: a NUL alone would end a string of the system's.
    const text = sample.text.replace(CONTROL, "");
    return text ? { ...envelope, type: "text", sample: { text } } : null;
  }
  if (value.type === "preedit") {
    if (
      typeof sample.text !== "string" ||
      sample.text.search(CONTROL) >= 0 ||
      new TextEncoder().encode(sample.text).length > 4096 ||
      !Number.isSafeInteger(sample.start) ||
      !Number.isSafeInteger(sample.length) ||
      (sample.start as number) < 0 ||
      (sample.length as number) < 0 ||
      (sample.start as number) + (sample.length as number) > sample.text.length
    )
      return null;
    return {
      ...envelope,
      type: "preedit",
      sample: { text: sample.text, start: sample.start as number, length: sample.length as number },
    };
  }
  if (value.type === "cancel-composition")
    return { ...envelope, type: "cancel-composition", sample: {} };
  if (value.type === "pointer") {
    if (
      !["move", "down", "up", "cancel"].includes(String(sample.type)) ||
      !finite(sample.x) ||
      !finite(sample.y) ||
      Math.abs(sample.x) > 8192 ||
      Math.abs(sample.y) > 8192
    )
      return null;
    if (
      sample.pointerId !== undefined &&
      (!Number.isSafeInteger(sample.pointerId) ||
        (sample.pointerId as number) < 0 ||
        (sample.pointerId as number) > 16)
    )
      return null;
    if (
      sample.button !== undefined &&
      (!Number.isSafeInteger(sample.button) ||
        (sample.button as number) < 0 ||
        (sample.button as number) > 4)
    )
      return null;
    if (
      sample.buttons !== undefined &&
      (!Number.isSafeInteger(sample.buttons) ||
        (sample.buttons as number) < 0 ||
        (sample.buttons as number) > 31)
    )
      return null;
    const modifiers = sample.modifiers;
    if (modifiers !== undefined && !mods(modifiers)) return null;
    if (sample.pointerType !== undefined) {
      if (
        typeof sample.pointerType !== "string" ||
        !["mouse", "touch", "pen", "unknown"].includes(sample.pointerType)
      )
        return null;
    }
    if (sample.primary !== undefined && typeof sample.primary !== "boolean") return null;
    if (
      sample.pressure !== undefined &&
      (!finite(sample.pressure) || sample.pressure < 0 || sample.pressure > 1)
    )
      return null;
    if (
      [sample.movementX, sample.movementY].some(
        (n) => n !== undefined && (!finite(n) || Math.abs(n) > 8192),
      )
    )
      return null;
    return {
      ...envelope,
      type: "pointer",
      sample: {
        type: sample.type as DesktopPointerSample["type"],
        x: sample.x,
        y: sample.y,
        ...(sample.pointerId === undefined ? {} : { pointerId: sample.pointerId as number }),
        ...(sample.button === undefined ? {} : { button: sample.button as number }),
        ...(sample.buttons === undefined ? {} : { buttons: sample.buttons as number }),
        ...(sample.pointerType === undefined
          ? {}
          : { pointerType: sample.pointerType as DesktopPointerSample["pointerType"] }),
        ...(sample.primary === undefined ? {} : { primary: sample.primary }),
        ...(sample.pressure === undefined ? {} : { pressure: sample.pressure }),
        ...(sample.movementX === undefined ? {} : { movementX: sample.movementX as number }),
        ...(sample.movementY === undefined ? {} : { movementY: sample.movementY as number }),
        ...(modifiers === undefined
          ? {}
          : {
              modifiers: {
                shift: modifiers.shift,
                alt: modifiers.alt,
                ctrl: modifiers.ctrl,
                meta: modifiers.meta,
              },
            }),
      },
    };
  }
  if (value.type === "wheel") {
    if (
      ![sample.x, sample.y, sample.deltaX, sample.deltaY].every(finite) ||
      [sample.x, sample.y].some((coordinate) => Math.abs(coordinate as number) > 8192) ||
      [sample.deltaX, sample.deltaY].some((delta) => Math.abs(delta as number) > 4096) ||
      !mods(sample.modifiers)
    )
      return null;
    if (
      sample.unit !== undefined &&
      (typeof sample.unit !== "string" || !["pixel", "line", "page"].includes(sample.unit))
    )
      return null;
    if (
      sample.lineStep !== undefined &&
      (!finite(sample.lineStep) || sample.lineStep <= 0 || sample.lineStep > 256)
    )
      return null;
    const modifiers = sample.modifiers as {
      shift: boolean;
      alt: boolean;
      ctrl: boolean;
      meta: boolean;
    };
    return {
      ...envelope,
      type: "wheel",
      sample: {
        x: sample.x as number,
        y: sample.y as number,
        deltaX: sample.deltaX as number,
        deltaY: sample.deltaY as number,
        modifiers: {
          shift: modifiers.shift,
          alt: modifiers.alt,
          ctrl: modifiers.ctrl,
          meta: modifiers.meta,
        },
        ...(sample.unit === undefined ? {} : { unit: sample.unit as DesktopWheelSample["unit"] }),
        ...(sample.lineStep === undefined ? {} : { lineStep: sample.lineStep }),
      },
    };
  }
  if (value.type === "key") {
    if (
      (sample.kind !== "down" && sample.kind !== "up") ||
      typeof sample.key !== "string" ||
      sample.key.length > 32 ||
      typeof sample.code !== "string" ||
      sample.code.length > 32 ||
      (!sample.key && !sample.code) ||
      !mods(sample.modifiers)
    )
      return null;
    if (
      !Number.isSafeInteger(sample.keyCode) ||
      (sample.keyCode as number) < 0 ||
      (sample.keyCode as number) > 65535 ||
      !Number.isSafeInteger(sample.location) ||
      (sample.location as number) < 0 ||
      (sample.location as number) > 3 ||
      typeof sample.repeat !== "boolean" ||
      typeof sample.composing !== "boolean"
    )
      return null;
    const modifiers = sample.modifiers as {
      shift: boolean;
      alt: boolean;
      ctrl: boolean;
      meta: boolean;
    };
    return {
      ...envelope,
      type: "key",
      sample: {
        kind: sample.kind,
        key: sample.key,
        code: sample.code,
        keyCode: sample.keyCode as number,
        location: sample.location as number,
        repeat: sample.repeat,
        composing: sample.composing,
        modifiers: {
          shift: modifiers.shift,
          alt: modifiers.alt,
          ctrl: modifiers.ctrl,
          meta: modifiers.meta,
        },
      },
    };
  }
  return null;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function size(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

function dimension(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0 && (value as number) <= 4096;
}

export function parseHello(value: unknown, sender: string, now = Date.now()): HostHello | null {
  if (!record(value) || value.v !== VERSION || value.peerId !== sender) return null;
  if (!size(value.name, 80) || !size(value.pubkey, 64) || !PUBKEY.test(value.pubkey)) return null;
  if (typeof value.ts !== "number" || Math.abs(now - value.ts) > 60_000) return null;
  if (!size(value.sig, 128) || !SIGNATURE.test(value.sig)) return null;
  return value as unknown as HostHello;
}

export function parseRequest(value: unknown, sender: string, recipient: string): Request | null {
  if (!record(value) || value.v !== VERSION || value.from !== sender || value.to !== recipient)
    return null;
  if (!size(value.id, 128) || !ID.test(value.id)) return null;
  if (!size(value.nonce, 128) || !ID.test(value.nonce)) return null;
  if (!size(value.pubkey, 64) || !PUBKEY.test(value.pubkey)) return null;
  if (!size(value.name, 80) || !size(value.sig, 128) || !SIGNATURE.test(value.sig)) return null;
  if (
    value.invite !== undefined &&
    (typeof value.invite !== "string" || !/^[0-9a-f]{32}$/.test(value.invite))
  )
    return null;
  return value as unknown as Request;
}

export function parseRequestCancel(value: unknown): RequestCancel | null {
  if (!record(value) || value.v !== VERSION) return null;
  if (!size(value.id, 128) || !ID.test(value.id)) return null;
  if (!size(value.nonce, 128) || !ID.test(value.nonce)) return null;
  return { v: VERSION, id: value.id, nonce: value.nonce };
}

export function parseDecision(value: unknown, sender: string, recipient: string): Decision | null {
  if (!record(value) || value.v !== VERSION || value.from !== sender || value.to !== recipient)
    return null;
  if (!size(value.id, 128) || !ID.test(value.id)) return null;
  if (!size(value.nonce, 128) || !ID.test(value.nonce)) return null;
  if (!size(value.pubkey, 64) || !PUBKEY.test(value.pubkey)) return null;
  if (typeof value.ok !== "boolean" || !size(value.sig, 128) || !SIGNATURE.test(value.sig))
    return null;
  if (
    value.ok
      ? value.reason !== ""
      : value.reason !== "denied" &&
        value.reason !== "busy" &&
        value.reason !== "unavailable" &&
        value.reason !== "expired"
  )
    return null;
  if (value.ok && (!size(value.sid, 128) || !ID.test(value.sid) || !size(value.secret, 128)))
    return null;
  if (!value.ok && (value.sid !== "" || value.secret !== "")) return null;
  return value as unknown as Decision;
}

export function parseSessionBinding(
  value: unknown,
  sender: string,
  recipient: string,
  sid: string,
  nonce: string,
): SessionBinding | null {
  if (
    !record(value) ||
    value.v !== VERSION ||
    value.from !== sender ||
    value.to !== recipient ||
    value.sid !== sid ||
    value.nonce !== nonce ||
    typeof value.pubkey !== "string" ||
    !PUBKEY.test(value.pubkey) ||
    typeof value.sig !== "string" ||
    !SIGNATURE.test(value.sig)
  )
    return null;
  return value as unknown as SessionBinding;
}

export function bindingFields(
  value: Pick<SessionBinding, "sid" | "nonce" | "from" | "to" | "pubkey">,
): [string, string, string, string, string] {
  return [value.sid, value.nonce, value.from, value.to, value.pubkey];
}

export function parseFrameMeta(value: unknown, sid: string): FrameMeta | null {
  if (!record(value) || value.v !== VERSION || value.sid !== sid) return null;
  const {
    frame,
    part,
    parts,
    length,
    width,
    height,
    logicalWidth,
    logicalHeight,
    encoding,
    base,
    codec,
    keyframe,
  } = value;
  if (!Number.isSafeInteger(frame) || (frame as number) < 1) return null;
  if (
    encoding !== "png" &&
    encoding !== "tiles" &&
    encoding !== "tiles-deflate" &&
    encoding !== "video"
  )
    return null;
  if (!Number.isSafeInteger(base) || (base as number) < 0 || (base as number) >= (frame as number))
    return null;
  if (encoding === "video") {
    if (typeof codec !== "string" || !CODEC_NAME.test(codec)) return null;
    if (typeof keyframe !== "boolean") return null;
    if (keyframe && base !== 0) return null;
    if (!keyframe && base === 0) return null;
  } else {
    if (codec !== undefined || keyframe !== undefined) return null;
    if (encoding === "png" && base !== 0) return null;
    if (encoding !== "png" && base === 0) return null;
  }
  if (!Number.isSafeInteger(parts) || (parts as number) < 1 || (parts as number) > MAX_PARTS)
    return null;
  if (!Number.isSafeInteger(part) || (part as number) < 0 || (part as number) >= (parts as number))
    return null;
  if (
    !Number.isSafeInteger(length) ||
    (length as number) < 1 ||
    (length as number) > MAX_IMAGE_BYTES
  )
    return null;
  if (!dimension(width) || !dimension(height) || width * height > MAX_PIXELS) return null;
  if (!dimension(logicalWidth) || !dimension(logicalHeight)) return null;
  return value as unknown as FrameMeta;
}

export function parseClientCaps(value: unknown, sid: string): ClientCaps | null {
  if (!record(value) || value.sid !== sid) return null;
  if (
    !Array.isArray(value.formats) ||
    value.formats.length > 8 ||
    !value.formats.every((format) => typeof format === "string" && format.length <= 32)
  )
    return null;
  const rawFeatures = value.features;
  let features: string[] = [];
  if (rawFeatures !== undefined) {
    if (
      !Array.isArray(rawFeatures) ||
      rawFeatures.length > 16 ||
      !rawFeatures.every((item) => typeof item === "string" && FEATURE_NAME.test(item))
    )
      return null;
    features = rawFeatures as string[];
  }
  const rawCodecs = value.codecs;
  let codecs: string[] = [];
  if (rawCodecs !== undefined) {
    if (
      !Array.isArray(rawCodecs) ||
      rawCodecs.length > 8 ||
      !rawCodecs.every((item) => typeof item === "string" && CODEC_NAME.test(item))
    )
      return null;
    codecs = rawCodecs as string[];
  }
  return {
    sid,
    formats: value.formats as string[],
    features,
    codecs,
  };
}

export function parseHostCaps(value: unknown, sid: string): HostCaps | null {
  if (!record(value) || value.v !== VERSION || value.sid !== sid) return null;
  const clipboard = value.clipboard;
  if (
    clipboard !== "off" &&
    clipboard !== "host-to-client" &&
    clipboard !== "client-to-host" &&
    clipboard !== "bidirectional"
  )
    return null;
  if (
    typeof value.resize !== "boolean" ||
    typeof value.pointerLock !== "boolean" ||
    typeof value.audio !== "boolean"
  )
    return null;
  const videoCodec = value.videoCodec;
  if (videoCodec !== null && (typeof videoCodec !== "string" || !CODEC_NAME.test(videoCodec)))
    return null;
  if (
    !Number.isSafeInteger(value.viewers) ||
    (value.viewers as number) < 1 ||
    (value.viewers as number) > MAX_VIEWERS_WIRE ||
    !Number.isSafeInteger(value.maxViewers) ||
    (value.maxViewers as number) < 1 ||
    (value.maxViewers as number) > MAX_VIEWERS_WIRE ||
    (value.viewers as number) > (value.maxViewers as number)
  )
    return null;
  return {
    v: VERSION,
    sid,
    clipboard,
    resize: value.resize,
    pointerLock: value.pointerLock,
    audio: value.audio,
    videoCodec,
    viewers: value.viewers as number,
    maxViewers: value.maxViewers as number,
  };
}

const counted = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1;

export function parseHostWaits(value: unknown, sid: string): HostWaits | null {
  if (!record(value) || value.v !== VERSION || value.sid !== sid) return null;
  const { waits, question, refused } = value;
  if (typeof waits !== "boolean" || typeof refused !== "boolean") return null;
  if (question !== null && !counted(question)) return null;
  return { waits, question, refused };
}

export function parseDismiss(value: unknown, sid: string): Dismiss | null {
  if (!record(value) || value.v !== VERSION || value.sid !== sid) return null;
  const { lease, question } = value;
  return counted(lease) && counted(question) ? { lease, question } : null;
}

export function parseHostGone(value: unknown, sid: string): HostGone | null {
  if (!record(value) || value.v !== VERSION || value.sid !== sid) return null;
  return value.why === "away" || value.why === "failed" ? value.why : null;
}

export function parseClipboardMessage(value: unknown, sid: string): ClipboardMessage | null {
  if (!record(value) || value.v !== VERSION || value.sid !== sid) return null;
  if (!Number.isSafeInteger(value.seq) || (value.seq as number) < 1) return null;
  if (typeof value.text !== "string" || value.text.length === 0) return null;
  if (new TextEncoder().encode(value.text).length > MAX_CLIPBOARD_BYTES) return null;
  return { v: VERSION, sid, seq: value.seq as number, text: value.text };
}

export function parseDisplayResizeRequest(
  value: unknown,
  sid: string,
): DisplayResizeRequest | null {
  if (!record(value) || value.v !== VERSION || value.sid !== sid) return null;
  if (
    !Number.isSafeInteger(value.seq) ||
    (value.seq as number) < 1 ||
    !Number.isSafeInteger(value.lease) ||
    (value.lease as number) < 1 ||
    !Number.isSafeInteger(value.width) ||
    !Number.isSafeInteger(value.height)
  )
    return null;
  const width = value.width as number;
  const height = value.height as number;
  if (
    width < MIN_DISPLAY_WIDTH ||
    width > MAX_DISPLAY_WIDTH ||
    height < MIN_DISPLAY_HEIGHT ||
    height > MAX_DISPLAY_HEIGHT ||
    width * height > MAX_PIXELS
  )
    return null;
  return { v: VERSION, sid, seq: value.seq as number, lease: value.lease as number, width, height };
}

export function parseDisplayResizeResult(value: unknown, sid: string): DisplayResizeResult | null {
  if (!record(value) || value.v !== VERSION || value.sid !== sid) return null;
  if (
    !Number.isSafeInteger(value.seq) ||
    (value.seq as number) < 1 ||
    typeof value.accepted !== "boolean" ||
    !Number.isSafeInteger(value.width) ||
    (value.width as number) < 0 ||
    (value.width as number) > MAX_DISPLAY_WIDTH ||
    !Number.isSafeInteger(value.height) ||
    (value.height as number) < 0 ||
    (value.height as number) > MAX_DISPLAY_HEIGHT
  )
    return null;
  const reason = value.reason;
  if (
    reason !== undefined &&
    reason !== "unsupported" &&
    reason !== "denied" &&
    reason !== "rate-limited" &&
    reason !== "invalid"
  )
    return null;
  return {
    v: VERSION,
    sid,
    seq: value.seq as number,
    accepted: value.accepted,
    width: value.width as number,
    height: value.height as number,
    ...(reason === undefined ? {} : { reason }),
  };
}

export function parsePointerLockMessage(value: unknown, sid: string): PointerLockMessage | null {
  if (!record(value) || value.v !== VERSION || value.sid !== sid) return null;
  if (
    !Number.isSafeInteger(value.lease) ||
    (value.lease as number) < 0 ||
    typeof value.locked !== "boolean"
  )
    return null;
  return { v: VERSION, sid, lease: value.lease as number, locked: value.locked };
}

export function parseAudioFrameMeta(value: unknown, sid: string): AudioFrameMeta | null {
  if (!record(value) || value.v !== VERSION || value.sid !== sid) return null;
  if (
    !Number.isSafeInteger(value.seq) ||
    (value.seq as number) < 1 ||
    !Number.isSafeInteger(value.sampleRate) ||
    (value.sampleRate as number) < MIN_AUDIO_RATE ||
    (value.sampleRate as number) > MAX_AUDIO_RATE ||
    (value.channels !== 1 && value.channels !== 2) ||
    !Number.isSafeInteger(value.frames) ||
    (value.frames as number) < 1 ||
    (value.frames as number) > MAX_AUDIO_FRAMES ||
    value.format !== "pcm16"
  )
    return null;
  return {
    v: VERSION,
    sid,
    seq: value.seq as number,
    sampleRate: value.sampleRate as number,
    channels: value.channels,
    frames: value.frames as number,
    format: "pcm16",
  };
}

/** Reject a forged encoded extent before any image decoder allocates pixels. */
export function pngMatchesFrame(bytes: Uint8Array, width: number, height: number): boolean {
  if (bytes.length < 33) return false;
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < signature.length; i++) if (bytes[i] !== signature[i]) return false;
  if (
    bytes[8] !== 0 ||
    bytes[9] !== 0 ||
    bytes[10] !== 0 ||
    bytes[11] !== 13 ||
    bytes[12] !== 73 ||
    bytes[13] !== 72 ||
    bytes[14] !== 68 ||
    bytes[15] !== 82
  )
    return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(16, false) === width && view.getUint32(20, false) === height;
}

export function helloFields(
  value: Pick<HostHello, "name" | "pubkey" | "peerId" | "ts">,
): [string, string, string, number] {
  return [value.name, value.pubkey, value.peerId, value.ts];
}

export function requestFields(
  value: Omit<Request, "sig">,
): [string, string, string, string, string, string, string] {
  return [
    value.id,
    value.nonce,
    value.from,
    value.to,
    value.pubkey,
    value.name,
    value.invite ?? "",
  ];
}

export function decisionFields(
  value: Omit<Decision, "sig">,
): [string, string, string, string, string, boolean, string, string, string] {
  return [
    value.id,
    value.nonce,
    value.from,
    value.to,
    value.pubkey,
    value.ok,
    value.reason,
    value.sid,
    value.secret,
  ];
}
