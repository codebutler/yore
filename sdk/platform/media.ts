// Renderer-neutral media playback capability.
//
// Applications receive a small value-oriented controller; the renderer owns
// the browser media element and its event objects.

export type Dispose = () => void;

export interface AudioMedia {
  source(value: string | null): void;
  readonly currentTime: number;
  readonly duration: number;
  play(): Promise<void>;
  pause(): void;
  seek(seconds: number): void;
  onLoadedMetadata(handler: () => void): Dispose;
  onTimeUpdate(handler: () => void): Dispose;
  onEnded(handler: () => void): Dispose;
  dispose(): void;
}

export function createAudioMedia(): AudioMedia {
  const element = new Audio();
  element.preload = "metadata";
  const listeners: Array<() => void> = [];

  function on(type: "loadedmetadata" | "timeupdate" | "ended", handler: () => void): Dispose {
    element.addEventListener(type, handler);
    const dispose = () => {
      element.removeEventListener(type, handler);
      const index = listeners.indexOf(dispose);
      if (index >= 0) listeners.splice(index, 1);
    };
    listeners.push(dispose);
    return dispose;
  }

  return {
    source(value) {
      element.src = value ?? "";
    },
    get currentTime() {
      return element.currentTime;
    },
    get duration() {
      return element.duration;
    },
    play: () => element.play(),
    pause: () => element.pause(),
    seek(seconds) {
      element.currentTime = seconds;
    },
    onLoadedMetadata: (handler) => on("loadedmetadata", handler),
    onTimeUpdate: (handler) => on("timeupdate", handler),
    onEnded: (handler) => on("ended", handler),
    dispose() {
      while (listeners.length) listeners[0]!();
      element.pause();
      element.src = "";
    },
  };
}
