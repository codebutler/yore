import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { Box, Button, Text, Window } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { filePathOfUrl } from "../../apps/filer/file-url.ts";
import type {
  AccountDeviceView,
  ConflictRow,
  ShareStatusView,
} from "../../sdk/system/sync/internal/status.ts";
import { fileUrlForPath } from "../../sdk/system/urls.ts";
import { renderSyncStatusBody, type SyncStatusActions } from "./sync-status.ts";
import { syncTrayState } from "./sync-icon.ts";

function nodes(node: WidgetNode): WidgetNode[] {
  return [node, ...node.childNodes.flatMap(nodes)];
}

const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
const bounds = { left: 0, top: 0, width: 120, height: 24, right: 120, bottom: 24 };

function pressButton(host: ReturnType<typeof recordingEnvironment>, button: Button) {
  host.renderer.emit({
    type: "press",
    id: button.id,
    button: 0,
    clientX: 4,
    clientY: 4,
    clickCount: 1,
    bounds,
    modifiers,
  });
}

describe("Sync Status window helpers and actions", () => {
  // The last sync's time is written with the hours the user chose.
  let releaseStorage = () => {};
  beforeEach(() => {
    releaseStorage = bindTestStorage(new Map());
  });
  afterEach(() => {
    releaseStorage();
  });

  test("fileUrlForPath encodes conflict filenames and round-trips through Filer filePathOfUrl", () => {
    const paths = [
      "/Home/Sync/Docs/notes.txt",
      "/Home/Sync/Docs/notes (from Studio).txt",
      "/Home/Sync/Docs/100% #1 ?draft.md",
    ];
    for (const p of paths) {
      const encoded = fileUrlForPath(p);
      expect(encoded.startsWith("file:///")).toBe(true);
      expect(filePathOfUrl(new URL(encoded))).toBe(p);
    }
  });

  test("renders share actions (Pause/Resume, Copy invite, Open folder) and conflict reveal", () => {
    const host = recordingEnvironment();
    const win = new Window({ frame: { name: "sync-status" } });
    const body = new Box();
    win.child(body);
    host.environment.mount(win);

    const activeShare: ShareStatusView = {
      id: "s1",
      name: "Documents Sync",
      localRoot: "/Home/Documents",
      inviteUrl: "sync:join?s=abc&k=123",
      peers: [{ pubkey: "p1", hostname: "Studio", online: true }],
      lastSyncAt: 1_700_000_000_000,
      paused: false,
    };
    const pausedShare: ShareStatusView = {
      id: "s2",
      name: "Photos",
      localRoot: "/Home/Sync/Photos",
      inviteUrl: "sync:join?s=def&k=456",
      peers: [],
      lastSyncAt: null,
      paused: true,
    };
    const conflict: ConflictRow = {
      shareId: "s1",
      path: "notes (from Studio).txt",
      absPath: "/Home/Documents/notes (from Studio).txt",
      at: 1_700_000_000_000,
      peerHostname: "Studio",
    };

    const calls: string[] = [];
    const actions: SyncStatusActions = {
      togglePause: (s) => {
        calls.push(`toggle:${s.id}:${String(s.paused)}`);
      },
      copyInvite: (s) => {
        calls.push(`copy:${s.inviteUrl}`);
      },
      openFolder: (s) => {
        calls.push(`open:${s.localRoot}`);
      },
      revealConflict: (c) => {
        calls.push(`reveal:${c.absPath}`);
      },
      clearConflicts: () => {
        calls.push("clear-conflicts");
      },
      openSettings: () => {
        calls.push("open-settings");
      },
    };

    try {
      renderSyncStatusBody(
        body,
        {
          transfers: [],
          shares: [activeShare, pausedShare],
          conflicts: [conflict],
          notice: "Invite link copied.",
        },
        actions,
      );

      const allNodes = nodes(body);
      const texts = allNodes.filter((n): n is Text => n instanceof Text).map((t) => t.getText());
      expect(texts).toContain("Documents Sync → /Home/Documents");
      expect(texts).toContain("✓ Up to date · Peers: Studio");
      expect(texts).toContain("Photos → /Home/Sync/Photos");
      expect(texts).toContain("Paused");
      expect(texts).toContain("Invite link copied.");

      const buttons = allNodes.filter((n): n is Button => n instanceof Button);
      const findBtn = (label: string, index = 0) =>
        required(
          buttons.filter((b) => b.getText() === label)[index],
          `button "${label}" #${String(index)}`,
        );

      pressButton(host, findBtn("Pause"));
      pressButton(host, findBtn("Resume"));
      pressButton(host, findBtn("Copy invite", 0));
      pressButton(host, findBtn("Open folder", 0));
      pressButton(host, findBtn("Open folder", 1));
      pressButton(host, findBtn("notes (from Studio).txt (from Studio)"));
      pressButton(host, findBtn("Clear"));
      pressButton(host, findBtn("Sync Settings…"));

      expect(calls).toEqual([
        "toggle:s1:false",
        "toggle:s2:true",
        "copy:sync:join?s=abc&k=123",
        "open:/Home/Documents",
        "open:/Home/Sync/Photos",
        "reveal:/Home/Documents/notes (from Studio).txt",
        "clear-conflicts",
        "open-settings",
      ]);
    } finally {
      win.dispose();
      host.environment.dispose();
    }
  });

  test("renders read-only share controls, .syncignore/relay metadata, and same-account device pairing", () => {
    const host = recordingEnvironment();
    const win = new Window({ frame: { name: "sync-status-v2" } });
    const body = new Box();
    win.child(body);
    host.environment.mount(win);

    const rwShare: ShareStatusView = {
      id: "s-rw",
      name: "Notes",
      localRoot: "/Home/Sync/Notes",
      inviteUrl: "sync:join?s=rw&k=1",
      readOnlyInviteUrl: "sync:join?s=rw&k=1&r=ro",
      role: "read-write",
      peers: [
        { pubkey: "p1", hostname: "Laptop", online: true, sameAccount: true, role: "read-write" },
        { pubkey: "p2", hostname: "Guest", online: true, role: "read-only" },
      ],
      lastSyncAt: 1_700_000_000_000,
      paused: false,
      offlineRelay: true,
      ignoreRuleCount: 4,
    };
    const roShare: ShareStatusView = {
      id: "s-ro",
      name: "Team Docs",
      localRoot: "/Home/Sync/Team Docs",
      inviteUrl: "sync:join?s=ro&k=2&r=ro",
      readOnlyInviteUrl: "sync:join?s=ro&k=2&r=ro",
      role: "read-only",
      peers: [],
      lastSyncAt: 1_700_000_000_000,
      paused: false,
    };
    const device: AccountDeviceView = {
      deviceId: "dev-studio",
      hostname: "Studio Mac",
      online: true,
      lastSeen: 1_700_000_000_000,
      shares: [
        { roomId: "rm-existing", name: "Notes", role: "read-write", joined: true },
        { roomId: "rm-new", name: "Archive", role: "read-only", joined: false },
      ],
    };

    const calls: string[] = [];
    const actions: SyncStatusActions = {
      togglePause: () => {},
      copyInvite: (s) => {
        calls.push(`rw:${s.id}`);
      },
      copyReadOnlyInvite: (s) => {
        calls.push(`ro:${s.id}`);
      },
      openFolder: () => {},
      syncFromDevice: (deviceId, roomId) => {
        calls.push(`pair:${deviceId}:${roomId}`);
      },
      revealConflict: () => {},
      clearConflicts: () => {},
      openSettings: () => {},
    };

    try {
      renderSyncStatusBody(
        body,
        { transfers: [], shares: [rwShare, roShare], conflicts: [], devices: [device] },
        actions,
      );
      const allNodes = nodes(body);
      const texts = allNodes.filter((n): n is Text => n instanceof Text).map((t) => t.getText());
      expect(texts).toContain("Team Docs (read-only) → /Home/Sync/Team Docs");
      expect(texts).toContain("✓ Up to date · Peers: Laptop (this account), Guest (read-only)");
      expect(
        texts.some((t) => t.includes(".syncignore: 4 rules") && t.includes("Blossom relay: On")),
      ).toBe(true);
      expect(texts).toContain("Your devices");
      expect(texts).toContain("Studio Mac (online)");
      expect(texts).toContain("Synced here");

      const buttons = allNodes.filter((n): n is Button => n instanceof Button);
      // Only the RW share gets "Copy invite"; both get "Copy read-only".
      expect(buttons.filter((b) => b.getText() === "Copy invite")).toHaveLength(1);
      const roBtns = buttons.filter((b) => b.getText() === "Copy read-only");
      expect(roBtns).toHaveLength(2);
      pressButton(host, required(roBtns[0], "first ro button"));
      pressButton(host, required(roBtns[1], "second ro button"));

      const syncHereBtn = required(
        buttons.find((b) => b.getText() === "Sync here"),
        "Sync here button",
      );
      pressButton(host, syncHereBtn);
      expect(calls).toEqual(["ro:s-rw", "ro:s-ro", "pair:dev-studio:rm-new"]);
    } finally {
      win.dispose();
      host.environment.dispose();
    }
  });

  test("syncTrayState reports idle synced, waiting, paused, transferring, and conflict states", () => {
    const share: ShareStatusView = {
      id: "s1",
      name: "Docs",
      localRoot: "/Home/Sync/Docs",
      inviteUrl: "sync:join?s=1&k=2",
      peers: [],
      lastSyncAt: null,
      paused: false,
    };
    expect(syncTrayState([], [{ ...share, paused: true }], 0)).toEqual({
      label: "Sync — Paused",
      icon: "px-sync",
      attention: false,
    });
    expect(syncTrayState([], [share], 0)).toEqual({
      label: "Sync — Waiting for peers (1 folder)",
      icon: "px-sync",
      attention: false,
    });
    expect(syncTrayState([], [{ ...share, lastSyncAt: 1000 }], 0)).toEqual({
      label: "Sync — Up to date (1 folder)",
      icon: "px-sync",
      attention: false,
    });
    expect(
      syncTrayState(
        [],
        [{ ...share, lastSyncAt: 1000, peers: [{ pubkey: "p1", hostname: "Mac", online: true }] }],
        0,
      ),
    ).toEqual({
      label: "Sync — Up to date (1 folder, 1 peer)",
      icon: "px-sync",
      attention: false,
    });
    expect(syncTrayState([], [share], 2)).toEqual({
      label: "Sync — 2 conflicts",
      icon: "px-sync",
      attention: true,
    });
    // A folder that waits for an answer comes before everything else.
    expect(
      syncTrayState(
        [],
        [{ ...share, stopped: { question: 1, why: "empty", files: 3, known: 3 } }],
        2,
      ),
    ).toEqual({ label: "Sync — “Docs” stopped", icon: "px-sync", attention: true });
  });

  test("a stopped share says what happened, and its buttons answer", () => {
    const host = recordingEnvironment();
    const win = new Window({ frame: { name: "sync-stopped" } });
    const body = new Box();
    win.child(body);
    host.environment.mount(win);
    const share: ShareStatusView = {
      id: "s1",
      name: "Docs",
      localRoot: "/Home/Sync/Docs",
      inviteUrl: "sync:join?s=1&k=2",
      peers: [],
      lastSyncAt: 1000,
      paused: false,
      stopped: { question: 2, why: "many", files: 25, known: 40 },
      problems: [{ path: "film.mov", why: "large" }],
    };
    const answers: string[] = [];
    const actions: SyncStatusActions = {
      togglePause: () => {},
      copyInvite: () => {},
      openFolder: () => {},
      revealConflict: () => {},
      clearConflicts: () => {},
      openSettings: () => {},
      answerStop: (each, answer) => void answers.push(`${each.id}:${answer}`),
      agreeToList: (each) => void answers.push(`${each.id}:${String(each.letOut)}`),
    };
    try {
      renderSyncStatusBody(body, { transfers: [], shares: [share], conflicts: [] }, actions);
      const all = nodes(body);
      const texts = all.filter((n): n is Text => n instanceof Text).map((t) => t.getText());
      expect(texts).toContain("25 of 40 files are gone. Nothing was deleted on other computers.");
      expect(texts).toContain("film.mov is larger than 64 MB and is not synced.");
      const buttons = all.filter((n): n is Button => n instanceof Button);
      for (const label of ["Get Them Back", "Delete Everywhere"])
        pressButton(
          host,
          required(
            buttons.find((b) => b.getText() === label),
            label,
          ),
        );
      expect(answers).toEqual(["s1:keep", "s1:delete"]);

      // What only the user's own list keeps back waits for a word, too.
      const { stopped: _, ...going } = share;
      const held = { ...going, letOut: ["Private/"] };
      expect(syncTrayState([], [held], 0)).toMatchObject({
        label: "Sync — “Docs” asks",
        attention: true,
      });
      renderSyncStatusBody(body, { transfers: [], shares: [held], conflicts: [] }, actions);
      const button = nodes(body).find(
        (n): n is Button => n instanceof Button && n.getText() === "Sync It Too",
      );
      pressButton(host, required(button, "Sync It Too"));
      expect(answers.at(-1)).toBe("s1:Private/");
    } finally {
      win.dispose();
      host.environment.dispose();
    }
  });
});
