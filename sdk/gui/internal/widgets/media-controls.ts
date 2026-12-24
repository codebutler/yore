import { effect, signal, untrack, type ReadSignal } from "../../../std/signal.ts";
import { SeekBar } from "../../seek-bar.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Menu } from "../menu-tree.ts";
import { Slider } from "./slider.ts";
import { Text } from "./text.ts";
import { Overlay } from "./overlay.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { Z_BANDS } from "../floating-layer.ts";
import { fillScreen } from "../full-screen.ts";
import { Widget, rgbColor, fillLength, px } from "./widget.ts";
import type { MediaPlayer } from "./media-player.ts";
import { subscribed } from "../listeners.ts";

function time(seconds: number, showHours: boolean): string {
  const total = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(total / 60);
  const secondsText = String(total % 60).padStart(2, "0");
  return showHours
    ? `${String(Math.floor(total / 3600))}:${String(minutes % 60).padStart(2, "0")}:${secondsText}`
    : `${String(minutes)}:${secondsText}`;
}

/** Shared transport chrome for an AudioPlayer or VideoPlayer. The player
 * owns playback; disposing the controls releases only their subscriptions.
 * Space toggles playback, Left/Right seek five seconds, Up/Down adjust volume.
 * The volume slider keeps its own standard slider keyboard behavior.
 *
 * @wren-control icon=play size=360x32 min=280x28 event=Click
 * @wren-category Content
 */
export class MediaControls extends Widget {
  readonly #player = signal<MediaPlayer | null>(null);
  readonly #presenting = signal(false);
  readonly #download = signal<(() => Promise<void> | void) | null>(null);
  #closePresentation: (() => void) | null = null;
  /** Controls a player without taking ownership of its lifetime. */
  constructor(player?: MediaPlayer) {
    super("box");
    this.#player.set(player ?? null);
    const error = new Text().size(11).mT(4).visible(false);
    // Keep the live region mounted even while its message is empty, so a
    // later playback failure is announced without moving keyboard focus.
    const status = new Box().statusRegion().child(error);
    let playbackGeneration = 0;
    this.own(
      effect(() => {
        this.#player.get()?.getSource();
        playbackGeneration++;
        error.text("").visible(false);
      }),
    );
    const toggle = () => {
      const player = this.#player.get();
      if (!player) return;
      const generation = ++playbackGeneration;
      error.visible(false);
      if (player.isPlaying()) player.pause();
      else
        void player.play().catch((reason: unknown) => {
          if (this.lifecycle === "disposed" || generation !== playbackGeneration) return;
          error.text(reason instanceof Error ? reason.message : String(reason)).visible(true);
        });
    };
    const play = new Button("Play").onClick(toggle).flexNone();
    const seekTo = (seconds: number) => {
      const player = this.#player.get();
      if (player) player.seek(Math.max(0, Math.min(player.duration(), seconds)));
    };
    const seek = new SeekBar({
      onScrub: seekTo,
      step: 0.001,
      formatValue: (value, max) => `${time(value, max >= 3600)} of ${time(max, max >= 3600)}`,
    })
      .grow()
      .minW(40);
    const clock = new Text().size(11).flexNone();
    const mute = new Button("Mute")
      .onClick(() => {
        const player = this.#player.get();
        if (player) player.muted(!player.isMuted());
      })
      .flexNone();
    const volume = new Slider(100, 0, 100, 5)
      .w(64)
      .flexNone()
      .ariaLabel("Volume")
      .onInput((value) => {
        this.#player
          .get()
          ?.volume(value / 100)
          .muted(false);
      });
    // Slider arrows are executed by the shared slider policy. Do not also seek.
    volume.onKeyStroke((key) => {
      if (key.key === " ") {
        if (key.kind === "down" && !key.repeat) toggle();
        return { type: "consume" };
      }
      return { type: "stop-propagation" };
    });
    const speedOptions = [0.5, 0.75, 1, 1.25, 1.5, 2];
    const speedItems = speedOptions.map((rate) =>
      new Menu(`${String(rate)}×`)
        .indicator("radio")
        .onClick(() => this.#player.get()?.playbackRate(rate)),
    );
    const speed = new Button("1×")
      .look("tool")
      .ariaLabel("Playback speed")
      .tooltip("Playback speed")
      .menu(new Menu().replaceItems(speedItems))
      .dropdown()
      .flexNone();
    const download = new Button()
      .look("tool")
      .icon("download")
      .ariaLabel("Save media")
      .tooltip("Save media")
      .flexNone()
      .onClick(() => {
        const save = this.#download.get();
        if (!save) return;
        void Promise.resolve()
          .then(save)
          .catch((reason: unknown) => {
            if (this.lifecycle === "disposed") return;
            error.text(reason instanceof Error ? reason.message : String(reason)).visible(true);
          });
      });
    const fullscreen = new Button()
      .look("tool")
      .icon("expand")
      .ariaLabel("Fullscreen")
      .tooltip("Fullscreen")
      .flexNone()
      .onClick(() => {
        if (this.#closePresentation) this.#closePresentation();
        else this.#openPresentation();
      });
    this.own(() => this.#closePresentation?.());
    const row = new Box()
      .flexRow()
      .items("center")
      .gap(6)
      .wFull()
      .children([play, seek, clock, mute, volume, speed, download, fullscreen]);
    this.flexCol()
      .gap(0)
      .wFull()
      .semantics({ role: "group", label: "Media controls" })
      .children([row, status]);
    // Buttons retain Space/Enter activation. The seek bar is the transport's
    // keyboard target, so Space never activates a button twice.
    seek.onKeyStroke((key) => {
      const player = this.#player.get();
      if (!player) return;
      if (key.ctrl || key.alt || key.meta || key.composing) return;
      if (
        ![" ", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(key.key)
      )
        return;
      if (key.kind === "down") {
        if (key.key === " " && !key.repeat) toggle();
        else if (key.key === "ArrowLeft") seekTo(player.currentTime() - 5);
        else if (key.key === "ArrowRight") seekTo(player.currentTime() + 5);
        else if (key.key === "Home") seekTo(0);
        else if (key.key === "End") seekTo(player.duration());
        else if (key.key === "ArrowUp") player.volume(player.getVolume() + 0.05).muted(false);
        else if (key.key === "ArrowDown") player.volume(player.getVolume() - 0.05).muted(false);
      }
      return { type: "consume" };
    });
    this.own(
      effect(() => {
        const player = this.#player.get();
        const rate = player?.getPlaybackRate() ?? 1;
        speed.text(`${String(rate)}×`).enabled(!!player);
        speedItems.forEach((item, index) => item.checked(speedOptions[index] === rate));
        download.visible(!!player && !!this.#download.get());
        fullscreen.visible(player?.mediaType === "video");
        const label = this.#presenting.get() ? "Exit fullscreen" : "Fullscreen";
        fullscreen.ariaLabel(label).tooltip(label);
        play.enabled(!!player);
        seek.enabled(!!player).tabIndex(player ? 0 : -1);
        mute.enabled(!!player);
        volume.enabled(!!player);
        if (!player) {
          seek.setMax(0).setValue(0);
          clock.text("0:00 / 0:00");
          return;
        }
        play.text(player.isPlaying() ? "Pause" : "Play");
        seek.setMax(player.duration()).setValue(player.currentTime());
        const duration = player.duration();
        const showHours = duration >= 3600;
        clock.text(`${time(player.currentTime(), showHours)} / ${time(duration, showHours)}`);
        mute.text(player.isMuted() ? "Unmute" : "Mute");
        volume.value(player.getVolume() * 100);
      }),
    );
  }

  /**
   * Pair these controls with a player. Neither widget owns the other's lifetime.
   *
   * @wren-design row=formula
   */
  player(value: MediaPlayer | null): this {
    this.#closePresentation?.();
    this.#player.set(value);
    return this;
  }

  /** Follows a signal of the player these controls are paired with (see `player`). */
  bindPlayer(value: ReadSignal<MediaPlayer | null>): this {
    return this.own(effect(() => this.player(value.get())));
  }

  /** The player these controls are paired with, or null where there is none. */
  getPlayer(): MediaPlayer | null {
    return this.#player.get();
  }

  /**
   * Offers a save action for the current media. The app supplies file policy.
   *
   * @wren-design
   */
  onDownload(handler: () => Promise<void> | void): this {
    const previous = untrack(() => this.#download.get());
    this.#download.set(handler);
    subscribed(() => {
      if (untrack(() => this.#download.get()) === handler) this.#download.set(previous);
    });
    return this;
  }

  #openPresentation(): void {
    const player = this.#player.get();
    const parent = player?.parent;
    if (!player || player.mediaType !== "video" || !parent || player.lifecycle !== "mounted")
      return;
    const environment = this.requireEnvironment();
    const original = widgetKernel(player).state.layout;
    const savedLayout = {
      width: original.width,
      height: original.height,
      minWidth: original.minWidth,
      minHeight: original.minHeight,
      maxWidth: original.maxWidth,
      maxHeight: original.maxHeight,
    };
    const placeholder = new Box();
    widgetKernel(placeholder).layout(savedLayout);
    parent.insert(placeholder, parent.childNodes.indexOf(player));
    const controls = new MediaControls(player).flexNone().p(8);
    const save = this.#download.get();
    if (save) controls.onDownload(save);
    const stage = new Box().grow().minH(0).wFull();
    const overlay = new Overlay({ dismissOnEscape: true })
      .z(Z_BANDS.dialog)
      .background(rgbColor(0, 0, 0))
      .flexCol()
      .children([stage, controls]);
    const leaveScreen = fillScreen(overlay, () => player.measure());
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      leaveScreen();
      this.#closePresentation = null;
      controls.#closePresentation = null;
      this.#presenting.set(false);
      const destination = placeholder.parent;
      if (destination && player.lifecycle !== "disposed") {
        widgetKernel(player).layout(savedLayout);
        player.flush();
        destination.insert(player, destination.childNodes.indexOf(placeholder));
        // Adopt the live media before closing its temporary renderer root.
        player.flush();
      }
      placeholder.dispose();
      overlay.close();
      if (this.lifecycle === "mounted") this.childNodes[0]?.childNodes.at(-1)?.focus();
    };
    this.#closePresentation = close;
    controls.#closePresentation = close;
    controls.#presenting.set(true);
    this.#presenting.set(true);
    placeholder.own(close);
    overlay.onDismiss(close);
    try {
      overlay.open(environment);
      widgetKernel(player).layout({
        width: fillLength(),
        height: fillLength(),
        minWidth: px(0),
        minHeight: px(0),
        maxWidth: undefined,
        maxHeight: undefined,
      });
      // Settle the old root's layout patches before the live peer changes owners.
      player.flush();
      stage.child(player);
      player.flush();
      controls.childNodes[0]?.childNodes.at(-1)?.focus();
    } catch (error) {
      close();
      throw error;
    }
  }
}
