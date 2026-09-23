export type WrenVM = {
  id: number;
  /** 0 = success, 1 = compile error, 2 = runtime error. */
  interpret(source: string): Promise<number>;
  /** False after dispose, or after a worker dies on its own. */
  alive(): boolean;
  /** Worker: terminates immediately. Main: frees after the current host call. */
  dispose(): void;
};

export type VMOptions = {
  /** Defaults to main for compatibility. Use worker for untrusted compute. */
  thread?: "main" | "worker";
  stdlib?: boolean;
  /** Extra Wren source compiled into the bootstrap after the stdlib/host
   *  classes. Its declarations are visible to every interpret, and errors in
   *  it are reported under module "stdlib" (see source-lines.ts), never at a
   *  line of the caller's source. */
  library?: string;
  write?: (text: string) => void;
  onError?: (type: number, module: string, line: number, message: string) => void;
  /** Fires after a library interpret (Bus dispatch) settles, success or failure. */
  onLibrarySettled?: () => void;
  methods?: Record<string, (arg: string) => unknown>;
  /** Worker results transfer ownership of their ArrayBuffer to the VM. */
  binMethods?: Record<string, (arg: Uint8Array) => unknown>;
};

export type VMHost = {
  write(text: string): void;
  onError(type: number, module: string, line: number, message: string): void;
  call(name: string, arg: string): Promise<string>;
  callBin(name: string, bytes: Uint8Array): Promise<Uint8Array>;
};

export function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)) || "Host call failed";
}
