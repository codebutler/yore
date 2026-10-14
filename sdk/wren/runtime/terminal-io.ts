/** What one VM write shows as an Output line: the text less its final
 *  newline, or null when nothing is left. Wren's `System.print(x)` writes `x`
 *  and its newline separately, so the bare `"\n"` write is dropped rather
 *  than shown as a blank line. Shared by IDE runs and test runs. */
export function outputLine(text: string): string | null {
  const trimmed = text.replace(/\n$/, "");
  return trimmed || null;
}

/** A line reader over a terminal's byte stream. Shared by made apps and IDE runs. */
export function terminalIO(
  args: readonly string[],
  stdin: { read(): Promise<Uint8Array | null> } | undefined,
  stdout: { write(bytes: Uint8Array): void },
) {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let pending = "";
  let eof = false;
  return {
    args,
    write(text: string) {
      stdout.write(encoder.encode(text));
    },
    async readLine(): Promise<string | null> {
      while (true) {
        const end = pending.indexOf("\n");
        if (end >= 0) {
          const line = pending.slice(0, end).replace(/\r$/, "");
          pending = pending.slice(end + 1);
          return line;
        }
        if (eof) {
          if (!pending) return null;
          const tail = pending;
          pending = "";
          return tail;
        }
        const chunk = (await stdin?.read()) ?? null;
        if (chunk === null) {
          eof = true;
          pending += decoder.decode();
        } else pending += decoder.decode(chunk, { stream: true });
      }
    },
  };
}
