// A picture or a sound at an address on the web, for a host with no browser
// around it. Who wrote the address need not be the user: it can stand in a
// stranger's post. So it reaches the Internet only, at each redirect too, and
// nobody is asked: a program that wants something nearer uses `Http`, which
// asks. What comes is held whole, so there is a limit to it.
import { guardedFetch } from "./guarded-fetch.ts";

const MAX_BYTES = 64 * 1024 * 1024;

export async function readWebAsset(
  url: string,
  signal?: AbortSignal,
  resolve?: Parameters<typeof guardedFetch>[3],
  send?: Parameters<typeof guardedFetch>[4],
): Promise<Uint8Array> {
  const reply = await guardedFetch(
    url,
    signal ? { signal } : {},
    () => Promise.reject(new Error(`${url} leads to this computer or its network`)),
    resolve,
    send,
  );
  if (!reply.ok) {
    await reply.body?.cancel();
    throw new Error(`${url}: HTTP ${String(reply.status)}`);
  }
  const parts: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop early ends the transfer.
  for await (const part of reply.body ?? []) {
    size += part.byteLength;
    if (size > MAX_BYTES) throw new Error(`${url} is larger than ${String(MAX_BYTES)} bytes`);
    parts.push(part);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.byteLength;
  }
  return bytes;
}
