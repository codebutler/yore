import { test, expect } from "bun:test";
import { openMenu, type MenuSurface, type MenuPanelHandle, type MenuRowHandle, type MenuRowHooks } from "./menu-controller.ts";
import type { MenuEntry, MenuItem } from "/js/ui/widgets/menu.tsx";

// A stub MenuSurface that records the mount/close calls + lets the test fire row
// events through the captured hooks — proving the controller's stack + cascade
// policy with ZERO DOM. This is the structural proof the policy is agnostic.
interface MountLog {
  kind: "root" | "flyout";
  id: string;
  parentEntry?: string;
}
function makeStub() {
  const mounts: MountLog[] = [];
  const closed: string[] = [];
  let safeZoneEnds = 0;
  let seq = 0;
  // The hooks the surface received for each panel, keyed by panel id, so the test
  // can simulate a row firing (hover-open / select).
  const hooksById = new Map<string, MenuRowHooks>();

  const row = (entry: MenuItem): MenuRowHandle => ({ entry });

  const surface: MenuSurface = {
    mountRoot(_items, _x, _y, _kind, _owner, hooks): MenuPanelHandle {
      const panel = { id: `p${++seq}` };
      mounts.push({ kind: "root", id: panel.id });
      hooksById.set(panel.id, hooks(panel));
      return panel;
    },
    mountFlyout(parentRow, _cursor, _owner, hooks): MenuPanelHandle {
      const panel = { id: `p${++seq}` };
      mounts.push({ kind: "flyout", id: panel.id, parentEntry: parentRow.entry.label });
      hooksById.set(panel.id, hooks(panel));
      return panel;
    },
    closePanel(panel): void { closed.push(panel.id); },
    endSafeZone(): void { safeZoneEnds++; },
  };
  // Throwing accessor — keeps the tests free of non-null assertions while still
  // failing loudly if a panel id was never mounted.
  const hooksFor = (id: string): MenuRowHooks => {
    const h = hooksById.get(id);
    if (!h) throw new Error(`no hooks for panel ${id}`);
    return h;
  };
  return { surface, mounts, closed, hooksEnd: () => safeZoneEnds, hooksFor, row };
}

const leaf = (label: string, onSelect = (): void => {}): MenuItem => ({ label, onSelect });
// A submenu row whose `items` stays the narrow MenuEntry[] (not the lazy-thunk
// union) so the tests can reference the items without a type assertion.
interface SubItem extends MenuItem { items: MenuEntry[]; }
const sub = (label: string, items: MenuEntry[]): SubItem => ({ label, onSelect: (): void => {}, items });

test("openMenu mounts a root panel", () => {
  const s = makeStub();
  openMenu(s.surface, [leaf("A")], 10, 20, "contextmenu", null);
  expect(s.mounts).toEqual([{ kind: "root", id: "p1" }]);
});

test("a submenu hover mounts a flyout at depth 1; selecting a leaf closes everything then fires", () => {
  const s = makeStub();
  let fired = "";
  const beta = leaf("Beta", () => { fired = "Beta"; });
  const more = sub("More", [beta]);
  openMenu(s.surface, [leaf("Alpha"), more], 0, 0, "menu", null);
  // Hover-open the "More" flyout.
  s.hooksFor("p1").openFlyout(s.row(more), { x: 5, y: 5 });
  expect(s.mounts.map((m) => m.kind)).toEqual(["root", "flyout"]);
  // Select Beta in the flyout → closes ALL panels (deepest first, then root) then fires.
  s.hooksFor("p2").selectLeaf(beta);
  expect(s.closed).toEqual(["p2", "p1"]); // flyout popped first, then root
  expect(fired).toBe("Beta");
});

test("opening a sibling flyout closes the deeper one first (cascade)", () => {
  const s = makeStub();
  const subB = sub("B", [leaf("B1")]);
  const subC = sub("C", [leaf("C1")]);
  openMenu(s.surface, [subB, subC], 0, 0, undefined, null);
  s.hooksFor("p1").openFlyout(s.row(subB), null); // p2 (depth 1)
  s.hooksFor("p1").openFlyout(s.row(subC), null); // closes p2, opens p3
  expect(s.closed).toContain("p2");
  expect(s.mounts.map((m) => m.id)).toEqual(["p1", "p2", "p3"]);
});

test("hovering a leaf closes any open deeper flyout (sibling switch)", () => {
  const s = makeStub();
  const subB = sub("B", [leaf("B1")]);
  openMenu(s.surface, [leaf("A"), subB], 0, 0, undefined, null);
  s.hooksFor("p1").openFlyout(s.row(subB), null); // p2
  s.hooksFor("p1").hoverLeaf(); // hovering leaf "A" at depth 0 → close depth>=1
  expect(s.closed).toContain("p2");
});

test("session.close tears the whole menu down", () => {
  const s = makeStub();
  const subB = sub("B", [leaf("B1")]);
  const session = openMenu(s.surface, [subB], 0, 0, undefined, null);
  s.hooksFor("p1").openFlyout(s.row(subB), null); // p2
  session.close();
  expect(s.closed).toEqual(["p2", "p1"]); // flyout first, then root
});

test("closeSelf on a flyout collapses just it (+deeper); on the root closes everything", () => {
  const s = makeStub();
  const bMore = sub("B-more", [leaf("X")]);
  const subB = sub("B", [bMore]);
  openMenu(s.surface, [subB], 0, 0, undefined, null);
  // Open B (p2, depth 1) then B-more (p3, depth 2).
  s.hooksFor("p1").openFlyout(s.row(subB), null);
  s.hooksFor("p2").openFlyout(s.row(bMore), null);
  expect(s.mounts.map((m) => m.id)).toEqual(["p1", "p2", "p3"]);
  // closeSelf on the depth-1 flyout collapses p2 + the deeper p3 (root stays).
  s.hooksFor("p2").closeSelf();
  expect(s.closed).toEqual(["p3", "p2"]);
  // closeSelf on the root tears the rest (just the root here) down.
  s.hooksFor("p1").closeSelf();
  expect(s.closed).toEqual(["p3", "p2", "p1"]);
});

test("notifyClosed drops a registry-closed panel from the stack without re-closing it", () => {
  const s = makeStub();
  const subB = sub("B", [leaf("B1")]);
  openMenu(s.surface, [leaf("A"), subB], 0, 0, undefined, null);
  s.hooksFor("p1").openFlyout(s.row(subB), null); // p2 (depth 1)
  // The surface tells the controller the registry already tore p2 down.
  s.hooksFor("p2").notifyClosed();
  expect(s.closed).toEqual([]); // notifyClosed does NOT call closePanel
  // Re-opening a sibling flyout must NOT try to re-close the already-gone p2.
  s.hooksFor("p1").openFlyout(s.row(subB), null); // p3
  expect(s.closed).toEqual([]); // stack was synced — no stale p2 close
  expect(s.mounts.map((m) => m.id)).toEqual(["p1", "p2", "p3"]);
});
