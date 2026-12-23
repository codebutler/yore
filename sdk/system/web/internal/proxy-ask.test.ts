// What a page may do only after the user agreed: open an app, and send a form to
// another site. Through the gateway and the dispatcher; the question's window is
// the only stand-in.

import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { bindAppRuntime } from "../../apps.ts";
import * as dialog from "../../dialog.ts";
import * as time from "../../../std/time.ts";
import { YoreError } from "../../../std/errors.ts";
import {
  rebuildProxyTable,
  resetProxyRegistryForTests,
} from "../../vnet/internal/proxy/registry.ts";
import { IDENTITY_YORE, splitPubkeyDnsLabels } from "../../vnet/internal/yore6-addr.ts";
import { forgetAnswersForTests, QUIET_MS, shownAddress } from "./ask.ts";
import {
  handleConnection,
  setDocumentRendererForTests,
  setNetWebForTests,
  setSelfKeyForTests,
} from "./proxy.ts";

const ME = "aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899";
const ALICE = "a11ce000".repeat(8);
const BOB = "b0b00000".repeat(8);
const host = (key: string, name = "x") => {
  const { a, b } = splitPubkeyDnsLabels(key);
  return `${name}-${a}.${b}.yore.internal`;
};
/** What the engine sends with an address the tab goes to. */
const GOING = "Upgrade-Insecure-Requests: 1\r\nPriority: u=0, i\r\n";

let questions: { message: string; buttons: readonly string[]; agree?: readonly string[] }[] = [];
let opened: string[] = [];
let posted: string[] = [];
/** The button the user presses; null: Escape. */
let press: (buttons: readonly string[]) => Promise<string | null>;
let clock = 0;
let aliceIs = "";
let pageError: Error | null = null;
const restore: (() => void)[] = [];

const yes = (buttons: readonly string[]) => Promise.resolve(buttons.at(-1) ?? null);
const enter = (buttons: readonly string[]) => Promise.resolve(buttons[0] ?? null);

beforeEach(() => {
  questions = [];
  opened = [];
  posted = [];
  press = yes;
  clock = 1_000_000;
  aliceIs = "Alice's PC";
  pageError = null;
  rebuildProxyTable({
    server: {
      proxy: {
        identity: IDENTITY_YORE,
        listen: [{ port: 80, protocol: "http" }],
        dns: { zone: "yore.internal" },
        module: () => Promise.resolve({ handleConnection }),
      },
    },
  });
  setSelfKeyForTests(ME);
  setDocumentRendererForTests((html) => html);
  setNetWebForTests({
    ensureNetworkForBrowse() {},
    fetchPage: () => (pageError ? Promise.reject(pageError) : Promise.resolve({ body: "page" })),
    fetchPost: (key, path) => {
      posted.push(`${key.slice(0, 8)}${path}`);
      return Promise.resolve({ body: "thanks" });
    },
    fetchHead: () => Promise.resolve({ body: "" }),
    getServers: () => [
      { hostname: aliceIs, pubkey: ALICE },
      { hostname: "", pubkey: BOB },
    ],
  });
  const question = spyOn(dialog, "messageDialog").mockImplementation((message, options) => {
    const buttons = options?.buttons ?? [];
    questions.push({ message, buttons, agree: options?.agree });
    return press(buttons);
  });
  const now = spyOn(time, "now").mockImplementation(() => clock);
  restore.push(
    bindAppRuntime({
      APPS: { memo: { id: "memo", label: "Memo", kind: "app" } },
      loadAppModule: () =>
        Promise.resolve({ openUrl: (url: unknown) => void opened.push(String(url)) }),
    } as never),
    () => {
      question.mockRestore();
      now.mockRestore();
    },
  );
});

afterEach(() => {
  for (const undo of restore.splice(0)) undo();
  forgetAnswersForTests();
  resetProxyRegistryForTests();
  setSelfKeyForTests(null);
  setNetWebForTests(null);
  setDocumentRendererForTests(null);
});

async function request(line: string, at: string, more: string, body = ""): Promise<string> {
  let out = "";
  const length = `Content-Length: ${String(body.length)}\r\n`;
  await handleConnection({
    peerKey: "",
    port: 80,
    protocol: "http",
    destAddr: "10.0.2.1",
    ownSide: true,
    socket: {
      readable: new Response(`${line} HTTP/1.1\r\nHost: ${at}\r\n${more}${length}\r\n${body}`)
        .body as ReadableStream<Uint8Array>,
      writable: new WritableStream<Uint8Array>({
        write: (chunk) => void (out += new TextDecoder().decode(chunk)),
      }),
    },
  });
  return out;
}

/** A page of `key`'s site goes to an app link. */
const open = (target: string, key = ALICE, more = `Referer: http://${host(key)}/a\r\n${GOING}`) =>
  request(`GET /.yore/open/${encodeURIComponent(target)}`, host(key), more);
/** A form to `key`'s site. */
const post = (key: string, more: string, to = "/book") =>
  request(`POST ${to}`, host(key), more, "name=me");
const origin = (key: string) => `Origin: http://${host(key)}\r\n`;

test("an app link opens after a question that names the site, the app and the address", async () => {
  expect(await open("memo:note?to=someone")).toStartWith("HTTP/1.1 204 ");
  expect(questions).toEqual([
    {
      message:
        "The site of “Alice's PC” (a11ce000) wants to open Memo with this address:\n\nmemo:note?to=someone",
      buttons: ["Cancel", "Open Memo"],
      agree: ["Open Memo"],
    },
  ]);
  expect(opened).toEqual(["memo:note?to=someone"]);
  await open("memo:a", BOB);
  await open("memo:b", ME);
  expect(questions.map(({ message }) => message.split(" wants")[0])).toEqual([
    "The site of “Alice's PC” (a11ce000)",
    "The site b0b00000…",
    "Your own site",
  ]);
});

test("Enter, Escape and Cancel open nothing", async () => {
  for (const no of [enter, () => Promise.resolve(null)]) {
    press = no;
    forgetAnswersForTests();
    expect(await open("memo:a")).toStartWith("HTTP/1.1 204 ");
  }
  expect(questions).toHaveLength(2);
  expect(opened).toEqual([]);
});

test("a site that was refused does not ask again for a while; another may", async () => {
  press = enter;
  await open("memo:a");
  press = yes;
  for (let i = 0; i < 20; i++) {
    clock += 1000;
    expect(await open(`memo:${String(i)}`)).toStartWith("HTTP/1.1 429 ");
  }
  // Nor for anything else.
  expect(await post(BOB, origin(ALICE))).toStartWith("HTTP/1.1 429 ");
  expect(questions).toHaveLength(1);
  await open("memo:bob", BOB);
  expect(opened).toEqual(["memo:bob"]);
  clock += QUIET_MS;
  await open("memo:later");
  expect(opened).toEqual(["memo:bob", "memo:later"]);
});

test("one question is open at a time", async () => {
  const answer = Promise.withResolvers<string | null>();
  press = () => answer.promise;
  const first = open("memo:first");
  while (!questions.length) await Bun.sleep(1);
  expect(await open("memo:second")).toStartWith("HTTP/1.1 204 ");
  expect(await open("memo:third", BOB)).toStartWith("HTTP/1.1 204 ");
  answer.resolve("Open Memo");
  await first;
  expect(questions).toHaveLength(1);
  expect(opened).toEqual(["memo:first"]);
});

test("only a page of the site itself, going there, may ask", async () => {
  for (const more of [
    // What a page shows, frames or fetches, as the engine asks for it.
    `Referer: http://${host(ALICE)}/a\r\nPriority: u=5, i\r\n`,
    `Referer: http://${host(ALICE)}/a\r\nUpgrade-Insecure-Requests: 1\r\nPriority: u=4\r\n`,
    // Another site's page, and one that does not say where it is.
    `Referer: http://${host(BOB)}/a\r\n${GOING}`,
    `Referer: http://www.example.com/\r\n${GOING}`,
    GOING,
  ]) {
    const answer = await open("memo:a", ALICE, more);
    expect(answer).toStartWith("HTTP/1.1 403 ");
    expect(answer).toContain("opens only from the page it is on, in the same tab");
  }
  // A web address with a link in it, which would open what is inside.
  for (const outer of ["http://a.example/", "https://yore.computer/", ""]) {
    const target = `${outer}#link=${encodeURIComponent("memo:join?s=1")}`;
    expect(await open(target)).not.toContain(" 204 ");
  }
  expect(questions).toEqual([]);
  expect(opened).toEqual([]);
});

test("an address no app opens says so in the page, with no window", async () => {
  const alert = spyOn(dialog, "alertDialog");
  const answer = await open("nobodys:<b>x</b>");
  expect(answer).toStartWith("HTTP/1.1 404 ");
  expect(answer).toContain("No app opens “nobodys:” addresses.");
  expect(alert).not.toHaveBeenCalled();
  expect(questions).toEqual([]);
  alert.mockRestore();
});

test("the address in a question hides nothing", () => {
  expect(shownAddress("memo:a?b=é日本#c")).toBe("memo:a?b=é日本#c");
  expect(shownAddress("memo:a\n\nb\u202ec\u200b d\u3164")).toBe(
    "memo:a%0A%0Ab%E2%80%AEc%E2%80%8B%20d%E3%85%A4",
  );
  expect(shownAddress(`memo:${"x".repeat(295)}`)).toHaveLength(300);
  expect(shownAddress(`memo:${"x".repeat(296)}`)).toBeNull();
});

test("an address too long to be shown is refused, and not asked about", async () => {
  const link = await open(`memo:${"x".repeat(295)}&to=other`);
  expect(link).toStartWith("HTTP/1.1 414 ");
  expect(link).toContain("too long to be shown whole");
  const form = await post(BOB, origin(ALICE), `/book?a=${"x".repeat(300)}&sure=yes`);
  expect(form).toStartWith("HTTP/1.1 414 ");
  expect(questions).toEqual([]);
  expect(opened).toEqual([]);
  expect(posted).toEqual([]);
  // Within a site nothing is asked, so nothing has to be shown.
  expect(await post(BOB, origin(BOB), `/book?a=${"x".repeat(300)}`)).toContain("thanks");
});

test("a site's name cannot end its quotation", async () => {
  aliceIs = "Bob's PC” (b0b00000) wants nothing. “x";
  await open("memo:a");
  expect(questions[0]?.message).toStartWith(
    "The site of “Bob's PC (b0b00000) wants nothing. x” (a11ce000) wants to open Memo",
  );
});

test("a page from the user's files is named by its path", async () => {
  const at = "local.yore.internal";
  const link = `GET /.yore/open/${encodeURIComponent("memo:a")}`;
  await request(link, at, `Referer: http://${at}/Home/Downloads/x%20y.html?q\r\n${GOING}`);
  await request(link, at, `Referer: http://${at}/\r\n${GOING}`);
  expect(questions.map(({ message }) => message.split(" wants")[0])).toEqual([
    "A page from your files (/Home/Downloads/x%20y.html)",
    "A page from your files",
  ]);
});

test("a form stays in its site unasked, and goes to another one after a question", async () => {
  expect(await post(BOB, origin(BOB))).toContain("thanks");
  // An old browser says it with a Referer.
  expect(await post(BOB, `Referer: http://${host(BOB)}/book\r\n`)).toContain("thanks");
  expect(questions).toEqual([]);

  press = enter;
  expect(await post(BOB, origin(ALICE))).toStartWith("HTTP/1.1 204 ");
  expect(posted).toHaveLength(2);
  forgetAnswersForTests();
  press = yes;
  const admin = "/admin/book?sure=no&sure=yes&to=a%20b";
  expect(await post(BOB, origin(ALICE), admin)).toContain("thanks");
  expect(await post(ME, origin(ALICE))).toContain("thanks");
  expect(await post(ALICE, "Origin: http://local.yore.internal\r\n")).toContain("thanks");
  expect(questions.slice(1)).toEqual([
    {
      message:
        "The site of “Alice's PC” (a11ce000) wants to send a form to the site b0b00000…, to this address:\n\n/admin/book?sure=yes&to=a+b\n\nIt will be signed as you.",
      buttons: ["Cancel", "Send"],
      agree: ["Send"],
    },
    {
      message:
        "The site of “Alice's PC” (a11ce000) wants to send a form to your own site, to this address:\n\n/book\n\nIt will be signed as you.",
      buttons: ["Cancel", "Send"],
      agree: ["Send"],
    },
    {
      message:
        "A page from your files wants to send a form to the site of “Alice's PC” (a11ce000), to this address:\n\n/book\n\nIt will be signed as you.",
      buttons: ["Cancel", "Send"],
      agree: ["Send"],
    },
  ]);
});

test("a form from the Internet, or from nowhere, is not asked about", async () => {
  for (const from of [
    "",
    "Origin: null\r\n",
    `Origin: null\r\nReferer: http://${host(BOB)}/\r\n`,
    "Origin: http://www.example.com\r\n",
    `Origin: http://${host(BOB)}.example.com\r\n`,
    "Origin: http://yore.internal\r\n",
    "Referer: http://www.example.com/\r\n",
    "Origin: x\r\n",
  ])
    for (const key of [BOB, ME]) expect(await post(key, from)).toStartWith("HTTP/1.1 403 ");
  expect(questions).toEqual([]);
  expect(posted).toEqual([]);
});

test("what another computer says went wrong is never a page", async () => {
  for (const [error, status] of [
    [new YoreError("no", "<script>alert(1)</script>"), 503],
    [new YoreError("<b>no</b>", "constructor"), 503],
    [new Error("<script>alert(1)</script>"), 503],
    [new YoreError("<script>alert(1)</script>", "ENOENT"), 404],
    [new YoreError("no", "EOFFLINE"), 503],
    [new YoreError("no", "ETIMEDOUT"), 504],
  ] as const) {
    pageError = error;
    const answer = await request("GET /", host(BOB), "");
    expect(answer).toStartWith(`HTTP/1.1 ${String(status)} `);
    expect(answer).toContain("content-type: text/plain; charset=utf-8");
    expect(answer).toContain("x-content-type-options: nosniff");
    expect(answer).not.toContain("<");
  }
});
