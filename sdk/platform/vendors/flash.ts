// Player-only Ruffle adapter. Catalog, downloads and navigation belong to the app.
import { adoptElementWhenRooted } from "../renderer/dom/dom.ts";
import { createPlayerFrameHost, type FramePost } from "../renderer/dom/iframe-host.ts";
import type { FlashConsoleAction, FlashConsoleState } from "../renderer/flash-console-contract.ts";
export interface FlashConsoleCallbacks {
  readonly onStatus: (message: string) => void;
  readonly onState: (state: FlashConsoleState) => void;
}
export interface FlashConsoleSurface {
  command(action: FlashConsoleAction): void;
  dispose(): void;
}
export function createFlashConsoleSurface(
  host: HTMLElement,
  callbacks: FlashConsoleCallbacks,
): FlashConsoleSurface {
  const stage = document.createElement("div");
  stage.className = "fl-player";
  adoptElementWhenRooted(
    stage,
    `.fl-player { position: absolute; inset: 0; display: flex; background: #000; } .fl-frame { flex: 1; width: 100%; height: 100%; border: 0; display: block; }`,
  );
  host.append(stage);
  const frames = createPlayerFrameHost(stage, "fl-frame");
  let framePost: FramePost | null = null;
  let movie: { name: string; started: boolean } | null = null;
  function refreshStatus(): void {
    callbacks.onState({ name: movie?.name ?? null, started: movie?.started ?? false });
    callbacks.onStatus(
      movie ? (movie.started ? movie.name : `Loading ${movie.name}…`) : "No movie loaded",
    );
  }
  function post(msg: unknown): void {
    framePost?.post(msg);
  }

  // Boot a fresh Ruffle iframe on the given .swf bytes. Shared by the catalog,
  // VFS Open, and openFile paths. `buf` is transferred into the iframe. The
  // handshake (player-ready → load → movie-started/movie-error) is scoped
  // per boot by the frame host itself — a stale callback from a replaced
  // iframe can never fire again (see PlayerFrameHost.boot's doc comment).
  function bootMovie(buf: ArrayBuffer, name: string): void {
    movie = { name, started: false };
    refreshStatus();
    const thisMovie = movie;
    framePost = frames.boot("sdk/platform/vendors/flash/player.html", (data) => {
      const msg = data as { type?: string; message?: unknown } | null;
      if (msg?.type === "player-ready") {
        framePost?.post({ cmd: "load", name: thisMovie.name, swf: buf }, [buf]);
      } else if (msg?.type === "movie-started") {
        thisMovie.started = true;
        refreshStatus();
      } else if (msg?.type === "movie-error") {
        callbacks.onState({
          name: thisMovie.name,
          started: false,
          error: String(msg.message || "Ruffle couldn’t play this movie."),
        });
      }
    });
  }

  function stopMovie(): void {
    frames.clear();
    framePost = null;
    movie = null;
  }

  return {
    command(action) {
      if (action.type === "load-movie") bootMovie(action.bytes.slice().buffer, action.name);
      else if (action.type === "stop") {
        stopMovie();
        refreshStatus();
      } else post({ cmd: action.type });
    },
    dispose() {
      frames.teardown();
      framePost = null;
      movie = null;
      stage.remove();
    },
  };
}
