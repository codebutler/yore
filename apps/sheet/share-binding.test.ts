import { expect, test } from "bun:test";
import { pushUnits, readUnits, snapshotUnits } from "../../sdk/net/yorelink/collab.ts";
import { joinDocs } from "../../sdk/net/yorelink/testing.ts";
import type { Y } from "../../vendor/yjs/yjs.mjs";
import { createSheetBinding } from "./share-binding.ts";
import { emptyBody, type SheetImage, type SheetState } from "./sheet-model.ts";

/** A window with a sheet, as the binding sees one. */
class Person {
  binding: Pick<ReturnType<typeof createSheetBinding>, "push"> | null = null;
  shown = 0;
  constructor(public state: SheetState) {}
  applyCollab = () => {
    this.shown++;
  };
  picture(id: string): SheetImage {
    const image = this.state.images.find((candidate) => candidate.id === id);
    if (!image) throw new Error(`no picture ${id}`);
    return image;
  }
}

type Bind = (doc: Y.Doc, person: Person) => ReturnType<typeof createSheetBinding>;
const newer: Bind = (doc, person) =>
  createSheetBinding(doc, person as unknown as Parameters<typeof createSheetBinding>[1]);

const copy = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

/** The binding of before the parts, as older versions still have it: all
 *  widths, all heights and all pictures are one value each. */
const older: Bind = (doc, person) => {
  const yCells = doc.getMap<unknown>("cells");
  const yMeta = doc.getMap<unknown>("meta");
  const meta = () => {
    const { cols, rows, images } = person.state;
    return copy({ cols, rows, images }) as Record<string, unknown>;
  };
  let cells = {};
  let rest = {};
  let isQueued = false;
  const push = () => {
    cells = pushUnits(yCells, cells, copy(person.state.cells) as Record<string, unknown>);
    rest = pushUnits(yMeta, rest, meta());
  };
  const heard = (_: unknown, transaction: { origin: unknown }) => {
    if (transaction.origin === "local" || isQueued) return;
    isQueued = true;
    queueMicrotask(() => {
      isQueued = false;
      const { state } = person;
      const shared = copy(readUnits(yMeta)) as Partial<SheetState>;
      state.cells = copy(readUnits(yCells)) as SheetState["cells"];
      state.cols = shared.cols ?? {};
      state.rows = shared.rows ?? {};
      state.images = shared.images ?? [];
      cells = snapshotUnits(state.cells);
      rest = snapshotUnits(meta());
    });
  };
  return {
    seed: push,
    push,
    observe() {
      yCells.observe(heard);
      yMeta.observe(heard);
    },
    unobserve() {
      yCells.unobserve(heard);
      yMeta.unobserve(heard);
    },
  };
};

const picture = (id: string, text = id): SheetImage => ({
  id,
  kind: "fancytext",
  anchor: { col: 1, row: 1, dx: 4, dy: 4 },
  w: 240,
  h: 70,
  text,
  styleId: 1,
});

const sheet = (): SheetState => ({
  ...emptyBody(),
  cells: { A1: { v: 1 }, B1: { v: 2, bold: true } },
  cols: { A: 100, B: 60 },
  rows: { "1": 30 },
  images: [picture("one"), picture("two")],
});

/** A host with `state` and a guest who has joined. */
async function pair({ host: hostSide = newer, guest: guestSide = newer, state = sheet() } = {}) {
  const net = joinDocs();
  const host = new Person(state);
  const guest = new Person(emptyBody());
  const hostBinding = hostSide(net.docs[0], host);
  const guestBinding = guestSide(net.docs[1], guest);
  hostBinding.seed();
  hostBinding.observe();
  guestBinding.observe();
  host.binding = hostBinding;
  guest.binding = guestBinding;
  const settle = async () => {
    let rounds = 0;
    do {
      if (++rounds > 20) throw new Error("the two never come to rest");
      net.deliver();
      await new Promise((resolve) => setTimeout(resolve, 0));
    } while (net.waiting);
  };
  await settle();
  return {
    host,
    guest,
    settle,
    /** Both change something before either has heard of the other. */
    async atOnce(hostChange: () => void, guestChange: () => void) {
      hostChange();
      hostBinding.push();
      guestChange();
      guestBinding.push();
      await settle();
    },
  };
}

test("two widths and two heights changed at once all stay", async () => {
  const { host, guest, atOnce } = await pair();
  await atOnce(
    () => {
      host.state.cols.A = 150;
      host.state.rows["2"] = 40;
    },
    () => {
      delete guest.state.cols.B;
      guest.state.cols.C = 90;
      guest.state.rows["3"] = 50;
    },
  );
  expect(host.state.cols).toEqual({ A: 150, C: 90 });
  expect(host.state.rows).toEqual({ "1": 30, "2": 40, "3": 50 });
  expect(guest.state).toEqual(host.state);
});

test("a guest of an empty sheet does not take the host for an older one", async () => {
  const { host, guest, atOnce } = await pair({ state: emptyBody() });
  await atOnce(
    () => {
      host.state.cols.A = 150;
    },
    () => {
      guest.state.cols.B = 90;
    },
  );
  expect(host.state.cols).toEqual({ A: 150, B: 90 });
  expect(guest.state).toEqual(host.state);
});

test("two pictures added at once are both there, and one that is deleted is gone", async () => {
  const { host, guest, atOnce } = await pair();
  await atOnce(
    () => {
      host.state.images.push(picture("host"));
      host.state.images = host.state.images.filter(({ id }) => id !== "one");
    },
    () => {
      guest.picture("one").text = "still here?";
      guest.state.images.push(picture("guest"));
    },
  );
  const ids = host.state.images.map(({ id }) => id);
  expect(ids[0]).toBe("two");
  expect(ids.slice(1).sort()).toEqual(["guest", "host"]);
  expect(guest.state).toEqual(host.state);
});

test("one moves a picture while the other writes in it and makes it larger", async () => {
  const { host, guest, atOnce } = await pair();
  await atOnce(
    () => {
      host.picture("one").anchor = { col: 5, row: 6, dx: 0, dy: 0 };
    },
    () => {
      Object.assign(guest.picture("one"), { text: "New words", styleId: 3, w: 300, h: 90 });
    },
  );
  expect(host.picture("one")).toEqual({
    id: "one",
    kind: "fancytext",
    anchor: { col: 5, row: 6, dx: 0, dy: 0 },
    w: 300,
    h: 90,
    text: "New words",
    styleId: 3,
  });
  expect(guest.state).toEqual(host.state);
});

test("pictures without an id, or with the same one, are all shared", async () => {
  const state = sheet();
  const { id: _id, ...nameless } = picture("", "Nameless");
  state.images.push(nameless as SheetImage, picture("one", "Twin"));
  const { host, guest } = await pair({ state });
  expect(host.state.images.map(({ text }) => text)).toEqual(["one", "two", "Nameless", "Twin"]);
  expect(guest.state).toEqual(host.state);
});

test("a guest sends nothing before the sheet has come in", () => {
  const net = joinDocs();
  const binding = newer(net.docs[1], new Person(emptyBody()));
  binding.observe();
  binding.push();
  expect(net.waiting).toBe(0);
});

test("a sheet without cells to read deletes nobody's", async () => {
  const { host, guest, settle } = await pair();
  const { cells } = guest.state;
  guest.state.cells = [] as unknown as SheetState["cells"];
  expect(() => guest.binding?.push()).toThrow(TypeError);
  guest.state.cells = cells;
  await settle();
  expect(host.state).toEqual(sheet());
});

test("a change that came in is not sent back, and is shown once", async () => {
  const { host, guest, settle } = await pair();
  const before = guest.shown;
  Object.assign(host.state.cells, { C1: { v: 3 } });
  host.state.cols.C = 90;
  host.binding?.push();
  await settle();
  expect(guest.shown).toBe(before + 1);
  expect(guest.state).toEqual(host.state);
});

for (const { name, host: hostSide, guest: guestSide } of [
  { name: "two newer sides", host: newer, guest: newer },
  { name: "an older guest", host: newer, guest: older },
  { name: "an older host", host: older, guest: newer },
]) {
  test(`${name}: every change of either comes across`, async () => {
    const start = sheet();
    const { host, guest, settle } = await pair({ host: hostSide, guest: guestSide });
    // What is saved while sharing is what was there before.
    expect(host.state).toEqual(start);
    expect(guest.state).toEqual(start);
    for (const [person, other] of [
      [host, guest],
      [guest, host],
    ] as const) {
      const push = async () => {
        person.binding?.push();
        await settle();
        expect(other.state).toEqual(person.state);
      };
      person.state.cells.A1 = { v: (Number(person.state.cells.A1?.v) || 0) + 1 };
      await push();
      person.state.cols.A = (person.state.cols.A ?? 0) + 10;
      await push();
      delete person.state.rows["1"];
      await push();
      person.state.rows["1"] = 44;
      await push();
      person.state.images.push(picture(person === host ? "host" : "guest"));
      await push();
      person.picture("one").w += 5;
      await push();
      person.state.images = person.state.images.filter(({ id }) => id !== "guest");
      await push();
    }
  });

  test(`${name}: a cell and a width changed at once both stay`, async () => {
    const { host, guest, atOnce } = await pair({ host: hostSide, guest: guestSide });
    await atOnce(
      () => {
        host.state.cells.A1 = { v: "host" };
      },
      () => {
        guest.state.cols.A = 123;
      },
    );
    expect(host.state.cells.A1).toEqual({ v: "host" });
    expect(host.state.cols.A).toBe(123);
    expect(guest.state).toEqual(host.state);
  });
}

test("what others changed stays when an older guest changes something after them", async () => {
  const { host, guest, atOnce, settle } = await pair({ guest: older });
  host.state.cols.A = 150;
  host.binding?.push();
  await settle();
  await atOnce(
    () => {},
    () => {
      guest.state.cols.B = 70;
    },
  );
  expect(host.state.cols).toEqual({ A: 150, B: 70 });
});
