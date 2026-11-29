import { TerminalSurface, Box, hexColor } from "../../sdk/gui/toolkit.ts";

import { readDocuments } from "./documents.ts";

import { mountView } from "../../sdk/gui/view.ts";
import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";

import {
  guestWispEndpoint,
  openKernelConsole,
  waylandWindowHost as host,
  type SurfaceEvent,
} from "../../sdk/lib/unkernel.ts";

export function create(context: AppFactoryContext) {
  return toolkitApp(
    context,
    {
      app: "unkernel",
      title: "Linux (aarch64)",
      label: "Linux (aarch64)",
      singleton: true,
      width: 740,
      height: 450,
    },
    (window) => {
      let session: ReturnType<typeof openKernelConsole> | undefined;
      let closed = false;
      const windows = new Map<string, ReturnType<typeof host.mountToplevel>>();
      function remove(id: string) {
        const mounted = windows.get(id);
        windows.delete(id);
        void mounted?.then(({ window, surface }) => {
          host.setCloseAction(window, null);
          surface.dispose();
          host.close(window);
        });
      }
      async function surfaceEvent(event: SurfaceEvent) {
        const { id, frame } = event;
        if (event.destroyed) {
          remove(id);
          return;
        }
        let mounted = windows.get(id);
        if (!mounted && frame) {
          mounted = host.mountToplevel({
            app: "unkernel",
            instanceKey: "wayland-" + id,
            title: event.title || "Wayland display",
            clientDecorated: false,
            hideFromTaskbar: false,
          });
          windows.set(id, mounted);
          const { window, surface } = await mounted;
          if (closed || !windows.has(id)) return;
          host.setCloseAction(window, () => session?.closeSurface(id));
          surface.onKey((key) => session?.key(id, key.code, key.kind === "down"));
          surface.onPointer((e) => {
            if (e.phase === "down") surface.focus();
          });
          window.activate();
          surface.focus();
        }
        if (!mounted) return;
        const { window, surface } = await mounted;
        if (closed || !windows.has(id)) return;
        if (event.title) window.setTitle(event.title);
        if (frame) {
          const size = surface.backingSize();
          if (size.width !== frame.width || size.height !== frame.height) {
            host.setBodySize(window, frame.width, frame.height);
            surface.setBacking(frame.width, frame.height);
          }
          surface.blitPixels(frame);
        }
      }
      const view = mountView(window, () => {
        const term = new TerminalSurface().absolute().inset(0).background(hexColor("#111111"));
        async function start({ cols, rows }: { cols: number; rows: number }) {
          try {
            const endpoint = await guestWispEndpoint();
            if (closed) return;
            session = openKernelConsole(
              endpoint,
              cols,
              rows,
              readDocuments,
              (event) => {
                void surfaceEvent(event).catch((error: unknown) => {
                  term.write(new TextEncoder().encode(String(error)));
                });
              },
              (data) =>
                term.write(typeof data === "string" ? new TextEncoder().encode(data) : data),
            );
            term.focusTerminal();
          } catch (error) {
            term.write(new TextEncoder().encode(String(error)));
          }
        }
        term
          .onReady((size) => {
            void start(size);
          })
          .onData((bytes) => session?.write(bytes))
          .onTerminalResize(({ cols, rows }) => session?.resize(cols, rows));
        window.fill().child(new Box().grow().relative().child(term));
        return { root: window };
      });
      return {
        dispose() {
          closed = true;
          for (const id of windows.keys()) remove(id);
          session?.close();
          view.dispose();
        },
      };
    },
    {
      onQuit: (view) => {
        view.dispose();
      },
    },
  );
}
