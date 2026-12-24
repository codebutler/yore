// Installing an app made in Wrench as a program of the computer's own (a
// Linux desktop). Unbound, it goes to the desktop's /Apps volume.

export interface MadeApp {
  readonly id: string;
  readonly label: string;
  /** A `px-` icon name. */
  readonly icon: string;
  readonly description?: string;
  readonly keywords?: readonly string[];
  /** The Start menu's folder. */
  readonly category: string;
  readonly startMenu: boolean;
  /** Whether it has a launcher on the desktop. */
  readonly onDesktop: boolean;
  /** The project's text, and the libraries it imports by path. */
  readonly body: string;
  readonly libraries: Readonly<Record<string, string>>;
  /** The project file it was made from. */
  readonly source: string;
  /** What other programs are told of it: its manifest's `verbs`, `events` and
   *  `fileActions`. */
  readonly dictionary?: Readonly<Record<string, unknown>>;
}

export interface InstalledMadeApp {
  readonly id: string;
  /** The id the running desktop knows it by. */
  readonly appId: string;
  /** The program's file. */
  readonly path: string;
  readonly label: string;
  readonly icon: string;
  readonly description: string;
  readonly source: string;
  readonly onDesktop: boolean;
}

export interface AppInstallerHost {
  /** The apps made and installed here. */
  list(): Promise<readonly InstalledMadeApp[]>;
  install(app: MadeApp): Promise<InstalledMadeApp>;
  uninstall(id: string): Promise<void>;
}

let current: AppInstallerHost | null = null;

export function bindAppInstallerHost(host: AppInstallerHost): () => void {
  if (current) throw new Error("The app installer is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export function appInstallerHost(): AppInstallerHost | null {
  return current;
}
