/** A service started with the desktop, or cleanup for a service started on
 * demand elsewhere. Stop-only contributions are owned synchronously. */
export type DesktopBackgroundServices = ReadonlyArray<
  | readonly [string, () => Promise<{ start(): Promise<void>; stop(): unknown }>]
  | { readonly name: string; readonly stop: () => unknown }
>;

export function startBackgroundServices(
  services: DesktopBackgroundServices,
  active: () => boolean,
  own: (stop: () => void) => void,
  warn: (message: string, error: unknown) => void = console.warn,
): void {
  const ownStop = (name: string, stop: () => unknown) => {
    own(() => {
      Promise.resolve(stop()).catch((error: unknown) => {
        warn(`[desktop] ${name} stop failed:`, error);
      });
    });
  };
  for (const service of services) {
    if ("stop" in service) {
      ownStop(service.name, service.stop);
      continue;
    }
    const [name, load] = service;
    load()
      .then((module) => {
        if (!active()) return;
        ownStop(name, () => module.stop());
        return module.start();
      })
      .catch((error: unknown) => {
        warn(`[desktop] ${name} bootstrap failed:`, error);
      });
  }
}
