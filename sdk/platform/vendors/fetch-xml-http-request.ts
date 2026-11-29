// Fetch-backed asynchronous XHR subset for pinned browser engines in Bun workers.
// A v86 build chooses filesystem reads whenever it sees Node's process marker,
// even for HTTP disk images. Other classic engines expect XHR directly. This
// shim uses fetch for local and remote URLs behind those existing loaders.
export class FetchXmlHttpRequest extends EventTarget {
  responseType = "";
  response: unknown = null;
  status = 0;
  readyState = 0;
  onload: (() => void) | null = null;
  onerror: ((error: unknown) => void) | null = null;
  onprogress:
    | ((event: {
        target: FetchXmlHttpRequest;
        loaded: number;
        total: number;
        lengthComputable: boolean;
      }) => void)
    | null = null;
  onreadystatechange: (() => void) | null = null;
  #url = "";
  #method = "GET";
  #headers = new Headers();
  #responseHeaders: Headers | null = null;
  #controller = new AbortController();
  #aborted(): boolean {
    return this.#controller.signal.aborted;
  }

  open(method: string, url: string): void {
    this.#method = method;
    this.#url = url;
    this.readyState = 1;
  }

  setRequestHeader(name: string, value: string): void {
    this.#headers.set(name, value);
  }

  getResponseHeader(name: string): string | null {
    return this.#responseHeaders?.get(name) ?? null;
  }

  overrideMimeType(_mime: string): void {
    // The caller's responseType determines decoding below.
  }

  abort(): void {
    this.#controller.abort();
  }

  send(body?: BodyInit | null): void {
    void fetch(this.#url, {
      method: this.#method,
      headers: this.#headers,
      body: body ?? undefined,
      signal: this.#controller.signal,
      referrerPolicy: "no-referrer",
    }).then(
      async (response) => {
        if (this.#aborted()) return;
        this.status = response.status;
        this.#responseHeaders = response.headers;
        if (this.responseType === "json") this.response = await response.json();
        else if (this.responseType === "arraybuffer") this.response = await response.arrayBuffer();
        else this.response = await response.text();
        if (this.#aborted()) return;
        this.readyState = 4;
        const loaded = this.response instanceof ArrayBuffer ? this.response.byteLength : 0;
        const total = Number(response.headers.get("Content-Length")) || loaded;
        this.onprogress?.({ target: this, loaded, total, lengthComputable: total > 0 });
        const progress = new Event("progress");
        Object.assign(progress, { loaded, total, lengthComputable: total > 0 });
        this.dispatchEvent(progress);
        this.onreadystatechange?.();
        this.onload?.();
        this.dispatchEvent(new Event("load"));
      },
      (error: unknown) => {
        if (!this.#controller.signal.aborted) {
          this.onerror?.(error);
          this.dispatchEvent(new Event("error"));
        }
      },
    );
  }
}
