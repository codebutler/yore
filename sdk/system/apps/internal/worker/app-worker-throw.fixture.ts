// A worker app whose create() throws: main's launch error carries the message
// for the user and the worker's stack for the log.
export function create(): never {
  throw new Error("fixture create failed");
}
