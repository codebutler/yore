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
