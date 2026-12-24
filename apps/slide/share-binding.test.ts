import { expect, test } from "bun:test";
import { pushUnits, readUnits, snapshotUnits } from "../../sdk/net/yorelink/collab.ts";
import { joinDocs } from "../../sdk/net/yorelink/testing.ts";
import { isRecord } from "../../sdk/std/record.ts";
import type { Y } from "../../vendor/yjs/yjs.mjs";
import {
  addBackgroundAfter,
  addCardAfter,
  deleteCard,
  newObject,
  parseStack,
  serializeStack,
} from "./model.ts";
import { createSlideBinding } from "./share-binding.ts";
import type { SlideCard, SlideObj, SlideStack } from "./slide-types.ts";

/** A window with a deck, as the binding sees one. */
class Person {
  binding: Pick<ReturnType<typeof createSlideBinding>, "push" | "observe" | "unobserve"> | null =
    null;
  /** Runs once, as the next deck is shown: text that was still being typed. */
  draft: (() => void) | null = null;

  constructor(public stack: SlideStack) {}

  applyCollab = () => {
    const { draft } = this;
    this.draft = null;
    draft?.();
  };

  card(id: string): SlideCard {
    const card = this.stack.cards.find((candidate) => candidate.id === id);
    if (!card) throw new Error(`no card ${id}`);
    return card;
  }
  object(id: string): SlideObj {
    const all = [...this.stack.cards, ...this.stack.backgrounds].flatMap((layer) => layer.objects);
    const object = all.find((candidate) => candidate.id === id);
    if (!object) throw new Error(`no object ${id}`);
    return object;
  }
  get cards(): (string | undefined)[] {
    return this.stack.cards.map((card) => card.id);
  }
  /** What a save would write, without the card in view, which is one's own. */
  get file(): unknown {
    return { ...(JSON.parse(serializeStack(this.stack)) as object), current: 0 };
  }
}

type Bind = (doc: Y.Doc, person: Person) => Omit<ReturnType<typeof createSlideBinding>, "shown">;
const newer: Bind = (doc, person) => createSlideBinding(doc, asEntry(person));
const asEntry = (person: Person) => person as unknown as Parameters<typeof createSlideBinding>[1];

/** The binding of before the parts, as older versions still have it: whole
 *  cards, and the order as one value. */
const older: Bind = (doc, person) => {
  const yCards = doc.getMap<unknown>("cards");
  const yBgs = doc.getMap<unknown>("bgs");
  const yMeta = doc.getMap<unknown>("meta");
  const byId = (units: readonly { id?: string }[]) =>
    JSON.parse(JSON.stringify(Object.fromEntries(units.map((unit) => [unit.id, unit])))) as Record<
      string,
      unknown
    >;
  const meta = () => ({
    width: person.stack.width,
    height: person.stack.height,
    order: person.cards,
  });
  let cards = {};
  let bgs = {};
  let rest = {};
  let isQueued = false;
  const push = () => {
    cards = pushUnits(yCards, cards, byId(person.stack.cards));
    bgs = pushUnits(yBgs, bgs, byId(person.stack.backgrounds));
    rest = pushUnits(yMeta, rest, meta());
  };
  const apply = () => {
    const all = JSON.parse(JSON.stringify(readUnits(yCards))) as Record<string, SlideCard>;
    const order = (yMeta.get("order") ?? Object.keys(all)) as string[];
    const { stack } = person;
    stack.cards = order.map((id) => all[id]).filter((card) => card !== undefined);
    stack.backgrounds = Object.values(
      JSON.parse(JSON.stringify(readUnits(yBgs))) as Record<string, SlideStack["backgrounds"][0]>,
    );
    stack.width = Number(yMeta.get("width"));
    stack.height = Number(yMeta.get("height"));
    stack.current = Math.max(0, Math.min(stack.current, stack.cards.length - 1));
    cards = snapshotUnits(byId(stack.cards));
    bgs = snapshotUnits(byId(stack.backgrounds));
    rest = snapshotUnits(meta());
    person.applyCollab();
  };
  const heard = (_: unknown, transaction: { origin: unknown }) => {
    if (transaction.origin === "local" || isQueued) return;
    isQueued = true;
    queueMicrotask(() => {
      isQueued = false;
      apply();
      push();
    });
  };
  const maps = [yCards, yBgs, yMeta];
  return {
    seed: push,
    push,
    observe() {
      for (const map of maps) map.observe(heard);
    },
    unobserve() {
      for (const map of maps) map.unobserve(heard);
    },
  };
};

const text = (id: string, content: string, x = 0) =>
  newObject("text", { id, content, x }) as SlideObj;

/** Two cards on one background, the first with two texts. */
function deck(): SlideStack {
  return parseStack(
    JSON.stringify({
      version: 2,
      width: 640,
      height: 400,
      current: 0,
      backgrounds: [{ id: "bg", paint: "", objects: [text("sky", "Sky")] }],
      cards: [
        {
          id: "one",
          bgId: "bg",
          transition: "none",
          paint: "",
          objects: [text("o1", "First"), text("o2", "Second")],
        },
        { id: "two", bgId: "bg", transition: "none", paint: "", objects: [text("o3", "Third")] },
      ],
    }),
  );
}

/** A host with `stack` and a guest who has joined. */
async function pair({ host: hostSide = newer, guest: guestSide = newer, stack = deck() } = {}) {
  const net = joinDocs();
  const host = new Person(stack);
  const guest = new Person(parseStack(""));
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

const SIDES = [
  { name: "two newer sides", host: newer, guest: newer },
  { name: "an older guest", host: newer, guest: older },
  { name: "an older host", host: older, guest: newer },
];

test("a guest gets the deck as the file has it", async () => {
  const { host, guest } = await pair();
  expect(host.file).toEqual({ ...deck() });
  expect(guest.file).toEqual(host.file);
});

test("two move and write on one card at once, and both changes stay", async () => {
  const { host, guest, atOnce } = await pair();
  await atOnce(
    () => {
      host.object("o1").x = 50;
    },
    () => {
      guest.object("o2").content = "Second, longer";
    },
  );
  for (const person of [host, guest]) {
    expect(person.object("o1").x).toBe(50);
    expect(person.object("o2").content).toBe("Second, longer");
  }
  expect(guest.file).toEqual(host.file);
});

test("one moves a text while the other writes in it", async () => {
  const { host, guest, atOnce } = await pair();
  await atOnce(
    () => {
      Object.assign(host.object("o1"), { x: 50, y: 60 });
    },
    () => {
      guest.object("o1").content = "First, longer";
    },
  );
  expect(guest.object("o1")).toMatchObject({ x: 50, y: 60, content: "First, longer" });
  expect(guest.file).toEqual(host.file);
});

test("two add something to one card at once", async () => {
  const { host, guest, atOnce } = await pair();
  await atOnce(
    () => {
      host.card("one").objects.push(text("h", "from the host"));
    },
    () => {
      guest.card("one").objects.push(text("g", "from the guest"));
    },
  );
  const ids = host.card("one").objects.map((object) => object.id);
  expect(ids.slice(0, 2)).toEqual(["o1", "o2"]);
  expect(ids.slice(2).sort()).toEqual(["g", "h"]);
  expect(guest.file).toEqual(host.file);
});

test("paint, transition and background of a card do not undo each other", async () => {
  const { host, guest, atOnce } = await pair();
  await atOnce(
    () => {
      host.card("one").paint = "data:image/png;base64,AAAA";
    },
    () => {
      guest.card("one").transition = "wipe";
      guest.object("sky").content = "Blue sky";
    },
  );
  expect(guest.card("one")).toMatchObject({
    paint: "data:image/png;base64,AAAA",
    transition: "wipe",
  });
  expect(host.object("sky").content).toBe("Blue sky");
  expect(guest.file).toEqual(host.file);
});

test("deleted by one and changed by the other is deleted", async () => {
  const { host, guest, atOnce } = await pair();
  await atOnce(
    () => {
      host.card("one").objects = host.card("one").objects.filter(({ id }) => id !== "o1");
    },
    () => {
      guest.object("o1").content = "still here?";
      guest.object("o2").content = "stays";
    },
  );
  expect(host.card("one").objects.map(({ id, content }) => [id, content])).toEqual([
    ["o2", "stays"],
  ]);
  expect(guest.file).toEqual(host.file);
});

test("a card deleted while the other writes on it is deleted on both sides", async () => {
  const { host, guest, atOnce } = await pair();
  await atOnce(
    () => {
      deleteCard(host.stack, 0);
    },
    () => {
      guest.card("one").objects.push(text("late", "too late"));
      guest.object("o3").content = "stays";
    },
  );
  expect(host.cards).toEqual(["two"]);
  expect(host.object("o3").content).toBe("stays");
  expect(guest.file).toEqual(host.file);
});

test("each deletes another of the last two cards: one empty card is left, the same for both", async () => {
  const { host, guest, atOnce } = await pair();
  await atOnce(
    () => {
      deleteCard(host.stack, 0);
    },
    () => {
      deleteCard(guest.stack, 1);
    },
  );
  expect(host.cards).toHaveLength(1);
  expect(host.card(host.cards[0] ?? "").objects).toEqual([]);
  expect(guest.file).toEqual(host.file);
  // It is a card like any other: what is put on it comes across.
  guest.card(guest.cards[0] ?? "").objects.push(text("new", "New"));
  await atOnce(
    () => {},
    () => {},
  );
  expect(host.object("new").content).toBe("New");
});

test("a background goes with its last card, but not while the other puts a card on it", async () => {
  const stack = deck();
  addBackgroundAfter(stack, 1);
  const painted = stack.cards[2];
  const background = stack.backgrounds[1];
  if (!painted || !background) throw new Error("a third card expected");
  background.objects.push(text("sea", "Sea"));
  const { host, guest, atOnce } = await pair({ stack });
  await atOnce(
    () => {
      deleteCard(host.stack, 2);
    },
    () => {
      addCardAfter(guest.stack, 2);
    },
  );
  expect(host.stack.cards).toHaveLength(3);
  expect(host.stack.cards[2]?.bgId).toBe(background.id);
  expect(host.object("sea").content).toBe("Sea");
  expect(guest.file).toEqual(host.file);
  await atOnce(
    () => {
      deleteCard(host.stack, 2);
    },
    () => {},
  );
  expect(guest.stack.backgrounds.map(({ id }) => id)).toEqual(["bg"]);
  expect(guest.file).toEqual(host.file);
});

test("the card in view stays in view when the other adds one before it", async () => {
  const { host, guest, atOnce } = await pair();
  guest.stack.current = 1;
  await atOnce(
    () => {
      addCardAfter(host.stack, 0);
    },
    () => {},
  );
  expect(guest.stack.cards).toHaveLength(3);
  expect(guest.stack.cards[guest.stack.current]?.id).toBe("two");
});

test("text still being typed goes across once the other's change is shown", async () => {
  const { host, guest, atOnce } = await pair();
  guest.draft = () => {
    guest.object("o2").content = "typed meanwhile";
  };
  await atOnce(
    () => {
      host.object("o1").content = "changed";
    },
    () => {},
  );
  expect(host.object("o2").content).toBe("typed meanwhile");
  expect(host.object("o1").content).toBe("changed");
  expect(guest.file).toEqual(host.file);
});

test("objects of a file without ids, or with the same ones, are all shared", async () => {
  const stack = deck();
  const { id: _id, ...nameless } = text("", "Nameless");
  stack.cards[0]?.objects.push(nameless as SlideObj, text("o1", "Twin"));
  const { host, guest } = await pair({ stack });
  expect(host.card("one").objects.map(({ content }) => content)).toEqual([
    "First",
    "Second",
    "Nameless",
    "Twin",
  ]);
  expect(guest.file).toEqual(host.file);
});

test("a guest sends nothing before the deck has come in", () => {
  const net = joinDocs();
  const guest = new Person(parseStack(""));
  const binding = newer(net.docs[1], guest);
  binding.observe();
  binding.push();
  expect(net.waiting).toBe(0);
});

for (const { name, host: hostSide, guest: guestSide } of SIDES) {
  const start = () => pair({ host: hostSide, guest: guestSide });

  test(`${name}: every change of either comes across`, async () => {
    const { host, guest, settle } = await start();
    expect(guest.file).toEqual(host.file);
    for (const [person, other] of [
      [host, guest],
      [guest, host],
    ] as const) {
      const push = async () => {
        person.binding?.push();
        await settle();
        expect(other.file).toEqual(person.file);
      };
      person.object("o1").content += "!";
      await push();
      person.card("one").objects.push(text(`by-${String(person === host)}`, "New"));
      await push();
      const { id } = addCardAfter(person.stack, 0);
      await push();
      expect(other.cards[1]).toBe(id);
      person.stack.width += 10;
      await push();
      deleteCard(person.stack, 1);
      await push();
      expect(other.cards).toEqual(["one", "two"]);
    }
  });

  test(`${name}: changes to two cards at once both stay`, async () => {
    const { host, guest, atOnce } = await start();
    await atOnce(
      () => {
        host.object("o1").content = "host";
      },
      () => {
        guest.object("o3").content = "guest";
      },
    );
    expect(host.object("o1").content).toBe("host");
    expect(host.object("o3").content).toBe("guest");
    expect(guest.file).toEqual(host.file);
  });

  test(`${name}: two cards added at once are both there`, async () => {
    const { host, guest, atOnce } = await start();
    const added: (string | undefined)[] = [];
    await atOnce(
      () => {
        added.push(addCardAfter(host.stack, 0).id);
      },
      () => {
        added.push(addCardAfter(guest.stack, 1).id);
      },
    );
    expect([...host.cards].sort()).toEqual(["one", "two", ...added].sort());
    expect(guest.file).toEqual(host.file);
  });
}

test("what others changed on a card stays when an older guest changes it after them", async () => {
  const { host, guest, atOnce, settle } = await pair({ guest: older });
  host.object("o1").x = 50;
  host.binding?.push();
  await settle();
  await atOnce(
    () => {},
    () => {
      guest.object("o2").content = "older";
    },
  );
  expect(host.object("o1").x).toBe(50);
  expect(host.object("o2").content).toBe("older");
});

test("the older maps hold whole cards, and nothing that older versions do not know", async () => {
  const net = joinDocs();
  const host = new Person(deck());
  const binding = newer(net.docs[0], host);
  binding.seed();
  deleteCard(host.stack, 0);
  binding.push();
  const cards = readUnits(net.docs[0].getMap("cards"));
  expect(cards).toEqual({ two: host.card("two") });
  expect(readUnits(net.docs[0].getMap("bgs"))).toEqual({ bg: host.stack.backgrounds[0] });
  const meta = readUnits(net.docs[0].getMap("meta"));
  expect(isRecord(meta) && meta).toEqual({ width: 640, height: 400, order: ["two"] });
  await Promise.resolve();
});

test("it is known when a guest's window shows the deck that has come", async () => {
  const { docs, deliver } = joinDocs();
  const [ada, bob] = [new Person(deck()), new Person(parseStack(""))];
  const [host, guest] = [newer(docs[0], ada), createSlideBinding(docs[1], asEntry(bob))];
  // Showing it takes a while.
  let show = () => {};
  const slow = new Promise<void>((resolve) => {
    show = resolve;
  });
  Object.assign(bob, { applyCollab: () => slow });
  guest.observe();
  host.seed();
  deliver();
  let isShown = false;
  const shown = guest.shown().then(() => {
    isShown = true;
  });
  await Bun.sleep(1);
  expect(isShown).toBe(false);
  show();
  await shown;
  expect(bob.cards).toEqual(["one", "two"]);
  guest.unobserve();
  for (const doc of docs) doc.destroy();
});
