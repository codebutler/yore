import { Color } from "../../sdk/std/color.ts";

export const SHARE_KIND = "calendar-share";
export interface SharePayload {
  v: 1;
  name: string;
  color: string;
  link: string;
}

export function buildShareLink(syncUrl: string, name: string, color: string): string {
  const sync = new URL(syncUrl);
  if (
    sync.protocol !== "sync:" ||
    sync.pathname !== "join" ||
    !sync.searchParams.get("s") ||
    !sync.searchParams.get("k")
  )
    throw new Error("Invalid sync invite");
  const secret = sync.searchParams.get("s");
  const key = sync.searchParams.get("k");
  if (secret === null || key === null) throw new Error("Invalid sync invite");
  const link = new URL("calendar:join");
  link.searchParams.set("s", secret);
  link.searchParams.set("k", key);
  link.searchParams.set("name", name);
  link.searchParams.set("color", color);
  return link.toString();
}

export function parseShareLink(
  raw: string,
): { syncUrl: string; name: string; color: string } | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "calendar:" || url.pathname !== "join") return null;
    const secret = url.searchParams.get("s"),
      key = url.searchParams.get("k");
    const name = url.searchParams.get("name"),
      color = url.searchParams.get("color");
    if (
      !secret ||
      !key ||
      !name ||
      !color ||
      !Color.parse(color) ||
      name.includes("/") ||
      name.includes("\\") ||
      name === "." ||
      name === ".."
    )
      return null;
    const sync = new URL("sync:join");
    sync.searchParams.set("s", secret);
    sync.searchParams.set("k", key);
    return { syncUrl: sync.toString(), name, color };
  } catch {
    return null;
  }
}

export function parseSharePayload(raw: string): SharePayload | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return null;
    const payload = value as Partial<SharePayload>;
    if (payload.v !== 1 || typeof payload.link !== "string") return null;
    const link = parseShareLink(payload.link);
    return link && payload.name === link.name && payload.color === link.color
      ? { v: 1, name: link.name, color: link.color, link: payload.link }
      : null;
  } catch {
    return null;
  }
}
