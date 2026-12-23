// HTTP requests, as a program makes them: the browser's fetch with the same
// reach a TypeScript app has (the page's origin, and any other origin that
// answers CORS under the page's cross-origin isolation), no prompt, and a
// response a program reads as text, JSON or bytes. Wren's Http is generated
// from it (sdk/wren/generated/net/http/).

/**
 * Fetches from the web: files the desktop serves, and any site that allows it.
 *
 * A request reaches what a TypeScript app's `fetch` reaches: the desktop's
 * own files by relative path (`img/icons/manifest.json`), and another origin
 * when that server allows cross-origin reads (CORS). For another site the user
 * is asked once whether the program may use the network; when they said no, the
 * call fails with an error. A request a server
 * refuses, or a network failure, is an error; a reply with an error status
 * (404, 500) is a response whose `ok` is false. A request still running when
 * the program ends is cancelled.
 *
 * @example
 * ```wren
 * import "net/http" for Http
 * var r = Http.fetch("img/icons/manifest.json")
 * System.print(r.ok) //> true
 * System.print(r.json()["pixelarticons"].count > 100) //> true
 * ```
 *
 * @wren-service
 */

import { socketHost } from "../platform/sockets.ts";
import { isWebAddress } from "../platform/web-address.ts";
import { webFetch } from "../platform/web-fetch.ts";
import type { JsonValue } from "../std/json-value.ts";
import type { Program } from "../system/program/internal/program.ts";
import { checkProgramMay } from "../system/scripting/internal/permissions.ts";
import { checkMayUseNetwork } from "../system/scripting/internal/program-network.ts";

/** How to make a request: its method and headers. */
export interface RequestOptions {
  /** The HTTP method ("GET" for `fetch` when none, "POST" for `upload`). */
  readonly method?: string;
  /** Request headers, by name. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Cancels the request when aborted (its owner ended). */
  readonly signal?: AbortSignal;
  /** The program asking (the caller supplies it): the user is asked once
   *  whether it may use the network. */
  readonly program?: Program;
}

/** How `fetch` makes a request: its method, headers and a text body. */
export interface FetchOptions extends RequestOptions {
  /** A text body: a form, JSON text. */
  readonly body?: string;
}

/** Makes an HttpResponse: assigned by its static block (the constructor is private). */
let response: (native: Response) => HttpResponse;

/**
 * A server's reply: its status and headers, and a body read once as text, JSON or bytes.
 *
 * @example
 * ```wren
 * import "net/http" for Http
 * var r = Http.fetch("img/icons/manifest.json")
 * System.print(r.status) //> 200
 * System.print(r.header("content-type").contains("json")) //> true
 * ```
 */
export class HttpResponse {
  readonly #native: Response;

  static {
    response = (native) => new HttpResponse(native);
  }

  private constructor(native: Response) {
    this.#native = native;
  }

  /** The status code: 200 for success, 404 for not found, and so on. */
  get status(): number {
    return this.#native.status;
  }

  /** The status code's words ("OK", "Not Found"; "" when the server sent none). */
  get statusText(): string {
    return this.#native.statusText;
  }

  /** Whether the status is a success (200 to 299). */
  get ok(): boolean {
    return this.#native.ok;
  }

  /** The address the reply came from, after any redirects. */
  get url(): string {
    return this.#native.url;
  }

  /** Whether the request was redirected on its way. */
  get redirected(): boolean {
    return this.#native.redirected;
  }

  /**
   * A header's value, by name in any case, or null when the reply has none.
   *
   * A cross-origin reply shows only the headers its server exposes.
   */
  header(name: string): string | null {
    return this.#native.headers.get(name);
  }

  /** The names of the headers the reply shows, in lower case and sorted. */
  headerNames(): string[] {
    const names: string[] = [];
    this.#native.headers.forEach((_value, name) => names.push(name));
    return names.sort();
  }

  /**
   * The body as text (UTF-8).
   *
   * A body is read once: text, json or bytes, not two of them.
   *
   * @example
   * ```wren
   * import "net/http" for Http
   * System.print(Http.fetch("img/icons/manifest.json").text().startsWith("{")) //> true
   * ```
   */
  text(): Promise<string> {
    return this.#native.text();
  }

  /** The body parsed as JSON: a Map, List, String, Num, Bool or null. */
  async json(): Promise<JsonValue> {
    return (await this.#native.json()) as JsonValue;
  }

  /** The body's raw bytes (an image, an archive). */
  async bytes(): Promise<Uint8Array> {
    return new Uint8Array(await this.#native.arrayBuffer());
  }
}

const SITE = new URL("../../", import.meta.url);

function resolveUrl(url: string): string {
  // In an app worker (including blob-shimmed nested workers), globalThis.fetch
  // cannot resolve relative paths like "img/icons/manifest.json". Resolve them
  // against the desktop root derived from this module's HTTP(S) URL.
  if (SITE.protocol === "http:" || SITE.protocol === "https:") {
    try {
      return new URL(url, SITE).href;
    } catch {
      return url;
    }
  }
  return url;
}

async function request(
  url: string,
  body: BodyInit | undefined,
  method: string,
  options: RequestOptions,
): Promise<HttpResponse> {
  const address = resolveUrl(url);
  const init: RequestInit = {
    method: options.method ?? method,
    ...(options.headers ? { headers: { ...options.headers } } : {}),
    ...(body !== undefined ? { body } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  };
  const web = isWebAddress(address);
  // On a computer of its own no browser keeps a page to its own site: every
  // address goes through the sockets' own rules, a redirect's included.
  const own = options.program ? socketHost() : null;
  if (!own && !web) {
    // Yore's own address may still send the request on to another.
    const reply = await webFetch(address, { ...init, redirect: "manual" });
    const sentOn = reply.type === "opaqueredirect" || (reply.status >= 301 && reply.status <= 308);
    if (!sentOn || reply.status === 304) return response(reply);
  }
  if (web || !own) await checkMayUseNetwork(options.program);
  if (own) {
    // Asked besides, before it reaches this computer or its network.
    const mayReachLocal = () => checkProgramMay(options.program, "local-network");
    return response(await own.fetch(address, init, mayReachLocal));
  }
  return response(await webFetch(address, init));
}

/**
 * Requests `url` and returns the reply once its headers arrive.
 *
 * `options` sets the `method`, `headers` and a text `body`.
 *
 * @example
 * ```wren
 * import "net/http" for Http
 * var r = Http.fetch("no/such/file.txt")
 * System.print(r.ok) //> false
 * System.print(r.status) //> 404
 * ```
 */
export function fetch(url: string, options: FetchOptions = {}): Promise<HttpResponse> {
  return request(url, options.body, "GET", options);
}

/**
 * Sends `body` (bytes) to `url` and returns the reply: a POST unless `options` names another method.
 *
 * @example
 * ```wren
 * import "net/http" for Http
 * var r = Http.upload("no/such/endpoint", "raw bytes", {"method": "PUT"})
 * System.print(r.ok) //> false
 * ```
 */
export function upload(
  url: string,
  body: Uint8Array,
  options: RequestOptions = {},
): Promise<HttpResponse> {
  return request(url, new Uint8Array(body), "POST", options);
}
