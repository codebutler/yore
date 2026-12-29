// A connection to a server, for the file protocols that speak over one.
import { connect } from "node:net";
import { YoreError } from "../../../sdk/std/errors.ts";
import type { SmbByteStream } from "../../../sdk/system/smb/internal/smb-client.ts";

const CONNECT_MS = 8000;

/** What a failure to connect means to somebody who does not know the words. */
const MEANS: Readonly<Record<string, string>> = {
  ENOTFOUND: "No computer with this name was found. Check the name",
  EAI_AGAIN: "You're not connected to a network",
  ECONNREFUSED: "This computer doesn't share files this way",
  EHOSTUNREACH: "The computer isn't responding",
  ENETUNREACH: "You're not connected to a network",
};

export function connectTcp(host: string, port: number): Promise<SmbByteStream> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port });
    const late = setTimeout(() => {
      socket.destroy();
      reject(new YoreError("The computer isn't responding", "ETIMEDOUT"));
    }, CONNECT_MS);
    const failed = (error: Error & { code?: string }) => {
      clearTimeout(late);
      const code = error.code ?? "EIO";
      reject(new YoreError(MEANS[code] ?? error.message, code, { cause: error }));
    };
    socket.once("error", failed);
    socket.once("connect", () => {
      clearTimeout(late);
      socket.off("error", failed);
      socket.setNoDelay(true);
      // Tells of a server that went away while nothing was asked of it.
      socket.setKeepAlive(true, 30_000);
      let hadError = false;
      const stream: SmbByteStream = {
        onData: null,
        onClose: null,
        send: (bytes) => {
          socket.write(bytes);
        },
        close: () => {
          socket.destroy();
        },
      };
      socket.on("data", (bytes: Uint8Array) => stream.onData?.(bytes));
      socket.on("error", () => {
        hadError = true;
      });
      socket.on("close", () => stream.onClose?.(hadError));
      resolve(stream);
    });
  });
}
