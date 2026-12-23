// A web request that asks before it leaves the Internet: each address it
// goes to, a redirect's too, is looked at first. TypeScript of Yore's own
// uses the runtime's `fetch`; this is for a program that may not be trusted.
import { lookup } from "node:dns/promises";
import { isIPv6 } from "node:net";
import type { LocalReach } from "../sockets.ts";
import { isInternetAddress } from "./internet-address.ts";

const HOPS = 20;
/** Not sent on to another site. */
const PRIVATE_HEADERS = ["authorization", "cookie", "proxy-authorization"];

/** The addresses of a name. */
export const addressesOf = async (host: string): Promise<string[]> =>
  (await lookup(host, { all: true })).map((each) => each.address);

export async function guardedFetch(
  url: string,
  init: RequestInit,
  mayReachLocal: LocalReach,
  resolve: (host: string) => Promise<readonly string[]> = addressesOf,
  send: (url: URL, init: RequestInit) => Promise<Response> = fetch,
): Promise<Response> {
  let at = new URL(url);
  // One that carries its own answer goes nowhere.
  if (at.protocol === "data:") return send(at, init);
  let { method = "GET", body } = init;
  const headers = new Headers(init.headers);
  let allowed = false;
  for (let hop = 0; hop <= HOPS; hop++) {
    if (at.protocol !== "http:" && at.protocol !== "https:")
      throw new TypeError(`A web request cannot go to ${at.protocol}`);
    const addresses = await resolve(at.hostname.replace(/^\[|\]$/g, ""));
    const [first] = addresses;
    if (first === undefined) throw new Error(`${at.hostname} has no address`);
    if (!allowed && !addresses.every(isInternetAddress)) {
      await mayReachLocal();
      allowed = true;
    }
    // The name is asked again by the request, and could answer otherwise.
    // Over https the certificate is then wrong; plain http goes to the
    // address that was looked at.
    const target = new URL(at);
    const sent = new Headers(headers);
    if (at.protocol === "http:" && !allowed) {
      target.hostname = isIPv6(first) ? `[${first}]` : first;
      sent.set("host", at.host);
    }
    const response = await send(target, {
      ...init,
      method,
      headers: sent,
      redirect: "manual",
      ...(body === undefined || body === null ? { body: undefined } : { body }),
    });
    const next =
      response.status >= 300 && response.status < 400 && response.headers.get("location");
    if (!next) {
      Object.defineProperties(response, {
        url: { value: at.href },
        redirected: { value: hop > 0 },
      });
      return response;
    }
    await response.body?.cancel();
    const to = new URL(next, at);
    if (to.origin !== at.origin) for (const name of PRIVATE_HEADERS) headers.delete(name);
    if (response.status === 303 || (response.status < 303 && method === "POST")) {
      method = method === "HEAD" ? "HEAD" : "GET";
      body = undefined;
      headers.delete("content-type");
      headers.delete("content-length");
    }
    at = to;
  }
  throw new Error("Too many redirects");
}
