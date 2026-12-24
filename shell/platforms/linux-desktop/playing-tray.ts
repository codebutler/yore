// The tray icon of what plays, whichever program plays it. It is there from
// when something first plays until the player stops or is gone.
import { Menu } from "../../../sdk/gui/toolkit.ts";
import { plainName } from "../../../sdk/std/plain-name.ts";
import type { Player, Players } from "./players.ts";
import { keepTrayIcon, type TrayLook } from "./tray-icon.ts";

/** Yore's own apps show in the tray themselves what they play. */
const OWN = "computer.yore.";

export function playingLook(
  player: Player | null,
  ask: { tell(member: string): void; raise(player: Player): void },
): TrayLook | null {
  if (!player || player.state === "stopped" || player.entry.startsWith(OWN)) return null;
  const program = plainName(player.program);
  const title = player.title ? plainName(player.title) : "";
  const artist = player.artist ? plainName(player.artist) : "";
  const playing = player.state === "playing";
  const row = (label: string, icon: string, member: string, can: boolean) =>
    new Menu(label)
      .icon(icon)
      .enabled(can)
      .onClick(() => {
        ask.tell(member);
      });
  const menu = new Menu().add(new Menu(title || program).header());
  if (artist) menu.add(new Menu(artist).header());
  menu
    .add(
      playing
        ? row("Pause", "pause", "Pause", player.canPause)
        : row("Play", "play", "Play", true),
    )
    .add(row("Next", "next", "Next", player.canNext))
    .add(row("Previous", "prev", "Previous", player.canPrevious));
  if (player.canRaise)
    menu.add(new Menu().separator()).add(
      new Menu(`Show ${program}`).onClick(() => {
        ask.raise(player);
      }),
    );
  const what = [title, artist].filter(Boolean).join(" — ");
  return {
    icon: playing ? "px-music" : "px-pause",
    label: `${what ? `${what} (${program})` : program}${playing ? "" : ", paused"}`,
    menu,
  };
}

export function showPlaying(players: Players, ended: AbortSignal): void {
  const told = (done: Promise<void>) => {
    done.catch((error: unknown) => {
      console.warn("[linux-desktop] the player was not asked:", String(error));
    });
  };
  keepTrayIcon("system-playing", ended, () =>
    playingLook(players.current.get(), {
      tell: (member) => {
        told(players.tell(member));
      },
      raise: (player) => {
        told(players.raise(player));
      },
    }),
  );
}
