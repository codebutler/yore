import { isAbsolute, resolve } from "node:path";
import { tmpdir } from "node:os";

export interface AppOptions {
  readonly app: "toolkit" | "glyphs";
  readonly assets: string;
  readonly profile: string;
  readonly frames: number;
  readonly capture?: string;
  readonly snapshot?: string;
  readonly scenario?: string;
}

export function appOptions(
  args: readonly string[],
  defaultApp: "toolkit" | "glyphs" = "glyphs",
): AppOptions {
  const values = new Map<string, string>();
  for (const arg of args) {
    const match = /^--(app|assets|profile|frames|capture|snapshot|scenario)=(.+)$/.exec(arg);
    if (!match || !match[1] || !match[2]) throw new Error(`Invalid option: ${arg}`);
    if (values.has(match[1])) throw new Error(`Duplicate option: ${match[1]}`);
    values.set(match[1], match[2]);
  }
  const app = values.get("app") ?? defaultApp;
  if (app !== "toolkit" && app !== "glyphs") throw new Error("--app must be toolkit or glyphs");
  const assets = values.get("assets");
  if (!assets || !isAbsolute(assets)) throw new Error("Pass --assets=/absolute/checkout");
  for (const key of ["profile", "capture", "snapshot", "scenario"]) {
    const value = values.get(key);
    if (value && !isAbsolute(value)) throw new Error(`--${key} must be absolute`);
  }
  const frames = Number(values.get("frames") ?? 0);
  if (!Number.isSafeInteger(frames) || frames < 0) throw new Error("Invalid frame limit");
  return {
    app,
    assets,
    frames,
    profile: values.get("profile") ?? resolve(tmpdir(), "yore-scriptc-single-app"),
    capture: values.get("capture"),
    snapshot: values.get("snapshot"),
    scenario: values.get("scenario"),
  };
}
