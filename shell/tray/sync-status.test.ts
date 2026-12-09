import { describe, expect, test } from "bun:test";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { Box, Button, Text, Window } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { filePathOfUrl } from "../../apps/filer/file-url.ts";
import type { ConflictRow, ShareStatusView } from "../../sdk/system/sync/internal/status.ts";
import { fileUrlForPath, renderSyncStatusBody, type SyncStatusActions } from "./sync-status.ts";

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
  test("fileUrlForPath encodes conflict filenames and round-trips through Filer filePathOfUrl", () => {
    const paths = [
      "/Home/Sync/Docs/notes.txt",
      "/Home/Sync/Docs/notes (conflicted copy from Studio 2026-12-09).txt",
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
      path: "notes (conflicted copy from Studio 2026-12-09).txt",
      absPath: "/Home/Documents/notes (conflicted copy from Studio 2026-12-09).txt",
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
      expect(texts).toContain("Peers: Studio");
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
      pressButton(
        host,
        findBtn("notes (conflicted copy from Studio 2026-12-09).txt (from Studio)"),
      );
      pressButton(host, findBtn("Clear"));
      pressButton(host, findBtn("Sync Settings…"));

      expect(calls).toEqual([
        "toggle:s1:false",
        "toggle:s2:true",
        "copy:sync:join?s=abc&k=123",
        "open:/Home/Documents",
        "open:/Home/Sync/Photos",
        "reveal:/Home/Documents/notes (conflicted copy from Studio 2026-12-09).txt",
        "clear-conflicts",
        "open-settings",
      ]);
    } finally {
      win.dispose();
      host.environment.dispose();
    }
  });
});
