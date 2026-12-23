// Calls to the objects of a QEMU's D-Bus, over the socket only we have.
import {
  encodeMessage,
  MESSAGE,
  messageStream,
  type DBusMessage,
  type DBusValue,
} from "../dbus/wire.ts";

export interface PeerCall {
  readonly path: string;
  readonly interface: string;
  readonly member: string;
  readonly signature?: string;
  readonly body?: readonly DBusValue[];
}

/** An object of ours that QEMU may call; undefined for a call it has not. */
export type PeerObject = (
  message: DBusMessage,
) => { readonly signature: string; readonly body: readonly DBusValue[] } | undefined;

const CALL_TIMEOUT_MS = 10_000;

export function createPeer(write: (bytes: Uint8Array, files?: readonly number[]) => void) {
  let serial = 0;
  const waiting = new Map<
    number,
    { resolve(body: readonly DBusValue[]): void; reject(error: Error): void }
  >();
  const signals = new Set<(message: DBusMessage) => void>();
  const objects = new Map<string, PeerObject>();
  const next = () => ++serial;

  const send = ({ path, ...call }: PeerCall, files: readonly number[] = []) => {
    const own = next();
    write(
      encodeMessage({
        ...call,
        path,
        type: MESSAGE.call,
        serial: own,
        ...(files.length ? { fileCount: files.length } : {}),
      }),
      files,
    );
    return own;
  };
  const hear = messageStream((message) => {
    if (message.type === MESSAGE.signal) {
      for (const listener of signals) listener(message);
      return;
    }
    if (message.type === MESSAGE.call) {
      const answer = objects.get(message.path ?? "")?.(message);
      write(
        encodeMessage({
          serial: next(),
          replySerial: message.serial,
          ...(answer
            ? { type: MESSAGE.reply, ...answer }
            : { type: MESSAGE.error, error: "org.freedesktop.DBus.Error.UnknownMethod" }),
        }),
      );
      return;
    }
    const call = waiting.get(message.replySerial ?? 0);
    if (!call) return;
    waiting.delete(message.replySerial ?? 0);
    if (message.type === MESSAGE.reply) call.resolve(message.body ?? []);
    else {
      const why = message.body?.[0];
      call.reject(
        new Error(`${message.error ?? "error"}: ${typeof why === "string" ? why : "no reason"}`),
      );
    }
  });

  return {
    hear,
    /** A call whose answer nobody waits for: a key, a move of the mouse. */
    tell(call: PeerCall): void {
      send(call);
    },
    call(call: PeerCall, files?: readonly number[]): Promise<readonly DBusValue[]> {
      return new Promise((resolve, reject) => {
        const own = send(call, files);
        const timer = setTimeout(() => {
          waiting.delete(own);
          reject(new Error(`QEMU did not answer ${call.member}`));
        }, CALL_TIMEOUT_MS);
        const done =
          <T>(then: (value: T) => void) =>
          (value: T) => {
            clearTimeout(timer);
            then(value);
          };
        waiting.set(own, { resolve: done(resolve), reject: done(reject) });
      });
    },
    onSignal(listener: (message: DBusMessage) => void): void {
      signals.add(listener);
    },
    serve(path: string, object: PeerObject): void {
      objects.set(path, object);
    },
    close(error: Error): void {
      for (const call of waiting.values()) call.reject(error);
      waiting.clear();
    },
  };
}
