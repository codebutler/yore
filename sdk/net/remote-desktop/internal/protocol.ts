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
export const PUBKEY = /^[0-9a-f]{64}$/;
export const SIGNATURE = /^[0-9a-f]{128}$/;
const ID = /^[a-zA-Z0-9_-]{8,128}$/;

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
  readonly encoding: "png" | "tiles" | "tiles-deflate";
  readonly base: number;
  readonly part: number;
  readonly parts: number;
  readonly length: number;
  readonly width: number;
  readonly height: number;
  readonly logicalWidth: number;
  readonly logicalHeight: number;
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
    if (
      typeof sample.text !== "string" ||
      !sample.text ||
      new TextEncoder().encode(sample.text).length > 4096
    )
      return null;
    return { ...envelope, type: "text", sample: { text: sample.text } };
  }
  if (value.type === "preedit") {
    if (
      typeof sample.text !== "string" ||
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
  const { frame, part, parts, length, width, height, logicalWidth, logicalHeight, encoding, base } =
    value;
  if (!Number.isSafeInteger(frame) || (frame as number) < 1) return null;
  if (encoding !== "png" && encoding !== "tiles" && encoding !== "tiles-deflate") return null;
  if (!Number.isSafeInteger(base) || (base as number) < 0 || (base as number) >= (frame as number))
    return null;
  if (encoding === "png" && base !== 0) return null;
  if (encoding !== "png" && base === 0) return null;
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
