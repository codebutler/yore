import { prepareCopiedText } from "../../clipboard.ts";
import type { RichEditingHost } from "../rich-editing-host.ts";
import type { RichSelectionFragment } from "../rich-editing-contract.ts";
import type { RichClipboardPayload } from "../rich-clipboard-payload.ts";

type ClipboardConstructor<Item> = new (data: {
  "text/plain": Promise<Blob>;
  "text/html": Promise<Blob>;
}) => Item;

/** Request the OS write during the gesture, then publish captured bytes. A
 * cut's owner callback cannot finish until the clipboard accepts them. */
export function publishRichClipboard<Item>(
  owner: Pick<RichEditingHost, "copyInput" | "cutInput">,
  cut: boolean,
  clipboard: { write(items: Item[]): Promise<void> },
  ClipboardItemType: ClipboardConstructor<Item>,
  capture: (fragment: RichSelectionFragment, signal: AbortSignal) => Promise<RichClipboardPayload>,
): Promise<void> {
  let resolve!: (value: RichClipboardPayload) => void;
  let reject!: (error: unknown) => void;
  const content = new Promise<RichClipboardPayload>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  const prepared = content.then((value) => {
    const text = prepareCopiedText(value.text);
    const html =
      text === value.text
        ? value.html
        : new Blob(
            [text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")],
            { type: "text/html" },
          );
    return { text, html };
  });
  const text = prepared.then((value) => new Blob([value.text], { type: "text/plain" }));
  const html = prepared.then((value) =>
    typeof value.html === "string" ? new Blob([value.html], { type: "text/html" }) : value.html,
  );
  void text.catch(() => {});
  void html.catch(() => {});
  let publication: Promise<void>;
  try {
    publication = clipboard.write([
      new ClipboardItemType({ "text/plain": text, "text/html": html }),
    ]);
  } catch (error) {
    // Propagate the original host/operation rejection identity, including nullable or non-Error reasons.
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors
    publication = Promise.reject(error);
  }
  void publication.catch(() => {});
  const write = async (fragment: RichSelectionFragment, signal: AbortSignal) => {
    resolve(await capture(fragment, signal));
    await publication;
  };
  const operation = cut ? owner.cutInput(write) : owner.copyInput(write);
  return operation.then(
    async () => {
      // Collapsed selection never invokes the writer.
      reject(new Error("Rich clipboard selection is empty"));
      await publication.catch(() => {});
    },
    async (error: unknown) => {
      reject(error);
      await publication.catch(() => {});
      throw error;
    },
  );
}
