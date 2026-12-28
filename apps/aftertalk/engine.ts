// apps/aftertalk/engine.ts — Thin DOM-free lifecycle wrapper connecting
// `apps/aftertalk/`'s primary loading window to `startAfterTalkDesktop`
// (`sdk/lib/aftertalk.ts`).

import {
  startAfterTalkDesktop,
  type AfterTalkDesktopCallbacks,
  type AfterTalkDesktopDriver,
} from "../../sdk/lib/aftertalk.ts";
import type { Box } from "../../sdk/gui/toolkit.ts";

export type { AfterTalkDesktopCallbacks, AfterTalkDesktopDriver };

export async function bootAfterTalkDesktop(
  host: Box,
  callbacks: AfterTalkDesktopCallbacks,
): Promise<AfterTalkDesktopDriver> {
  return startAfterTalkDesktop(host, callbacks);
}
