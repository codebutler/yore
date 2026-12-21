// The Preview widget: it hands the host's previews service a mailbox id and
// nothing else, the host draws the card, and a late card for an older letter
// never replaces a newer one. (These were Mail's own preview tests before
// Mail became a Wrench app: mail-window.test.ts.) That a forged letter never
// reaches a card is sdk/system/mail/previews.test.ts.

import { expect, test } from "bun:test";
import { itemAt } from "../../../std/array.ts";
import { memoryWidgetState, type PreviewHost } from "../host-services.ts";
import { recordingEnvironment } from "../../test-environment.ts";
import { Box } from "./box.ts";
import { Preview } from "./preview.ts";
import { Text } from "./text.ts";

/** What the preview shows as text, its view's included. */
function shown(preview: Preview): string {
  const texts: string[] = [];
  const walk = (node: { childNodes: readonly unknown[] }): void => {
    for (const child of node.childNodes) {
      if (child instanceof Text) texts.push(child.getText());
      if (child instanceof Box || child instanceof Text) walk(child);
    }
  };
  walk(preview);
  return texts.join("|");
}

function mounted(previews?: PreviewHost) {
  const host = recordingEnvironment(320, true, {
    host: { widgetState: memoryWidgetState(), ...(previews ? { previews } : {}) },
  });
  const preview = new Preview();
  preview.mount(host.renderer, "root", host.environment);
  return {
    preview,
    dispose: () => {
      host.environment.dispose();
    },
  };
}

/** A previews service with a card for letter `id` only, recording what it is asked. */
function drawing(id: string, gate?: Promise<void>, asked: unknown[][] = []): PreviewHost {
  return {
    mount: async (...args) => {
      asked.push(args.slice(1));
      await gate;
      const [slot, letter] = args;
      if (letter !== id) return null;
      const card = new Text(`card for ${letter}`);
      slot.replaceChildren([card]);
      return () => {
        slot.remove(card);
        card.dispose();
      };
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("the host is given the mailbox id and nothing else", async () => {
  const asked: unknown[][] = [];
  const { preview, dispose } = mounted(drawing("41", undefined, asked));
  preview.letter("41");
  await settle();
  expect(asked).toEqual([["41"]]);
  expect(shown(preview)).toBe("card for 41");
  expect(preview.getLetter()).toBe("41");
  dispose();
});

test("a letter with no card shows the fallback and no actions", async () => {
  const { preview, dispose } = mounted(drawing("41"));
  preview.letter("42");
  await settle();
  expect(shown(preview)).toBe("This letter can't be shown here.");
  dispose();
});

test("a failing card shows the fallback", async () => {
  const { preview, dispose } = mounted({
    mount: () => Promise.reject(new Error("failed")),
  });
  preview.letter("41");
  await settle();
  expect(shown(preview)).toBe("This letter can't be shown here.");
  dispose();
});

test("the card replaces the fallback, and null takes it down", async () => {
  const { preview, dispose } = mounted(drawing("41"));
  preview.letter("41");
  expect(shown(preview)).toBe("This letter can't be shown here.");
  await settle();
  expect(shown(preview)).toBe("card for 41");
  preview.letter(null);
  expect(itemAt(preview.childNodes, 0)).toBeUndefined();
  dispose();
});

test("a late card cannot replace a newer letter", async () => {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  const { preview, dispose } = mounted(drawing("41", gate));
  preview.letter("41");
  preview.letter("42");
  open();
  await settle();
  expect(shown(preview)).not.toContain("card for 41");
  expect(shown(preview)).toBe("This letter can't be shown here.");
  dispose();
});

test("with no previews service, the fallback stays", async () => {
  const { preview, dispose } = mounted();
  preview.fallback("Open Calendar to see this invite.");
  preview.letter("41");
  await settle();
  expect(shown(preview)).toBe("Open Calendar to see this invite.");
  dispose();
});
