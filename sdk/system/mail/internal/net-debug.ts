/** Diagnostic metadata only: never pass letter content or cryptographic material. */
export function mailNetDebug(event: string, detail: Record<string, string | number>): void {
  try {
    if (
      (
        globalThis as { localStorage?: { getItem(key: string): string | null } }
      ).localStorage?.getItem("yore.mail.netDebug") === "1"
    )
      console.info("[mail-net]", event, detail);
  } catch {}
}
