/**
 * A fixture app's Wren service, `import "demo" for Demo`.
 *
 * The generator tests copy this directory to `apps/demo/` in a throwaway
 * tree and generate it there (sdk/wren/gen/gen.test.ts,
 * sdk/wren/modules.test.ts). It is never generated from here: the real
 * build skips `fixtures/` directories.
 *
 * @wren-service Demo
 */

/** A place the demo app knows. */
export interface DemoPlace {
  /** Its name. */
  readonly name: string;
  /** How far it is, in miles. */
  readonly miles: number;
}

/** Answers text back, as the app says it. */
export function echo(text: string): string {
  return text;
}

/** The place called name. */
export function place(name: string): Promise<DemoPlace> {
  return Promise.resolve({ name, miles: 0 });
}
