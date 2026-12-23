import { defined } from "../invariants.ts";
// Prepare the exact source a project runs. Readers and presentation choices
// are supplied by its host; this module installs no environment and owns no VM.

import { findClass, outline } from "./code-model.ts";
import { withMobileOverrides } from "./form-model.ts";
import {
  resolveLibraries,
  type LibraryProblem,
  type LibraryReader,
  type ResolvedLibraries,
} from "./libraries.ts";
import {
  STARTUP_MAIN,
  hasMainRun,
  projectSource,
  selfPlacingUserControl,
  viewedExts,
  type ProjectDoc,
  type ProjectSource,
} from "./project-model.ts";
import { libraryControlsOf, registryUserControls } from "./program-units.ts";
import {
  bootSource,
  documentsSource,
  documentsStartSource,
  preludeForms,
  preludeSource,
  runnableFormCode,
  runnableUserControlCode,
  startSource,
  verbMethods,
  verbsSource,
  type BootForm,
  type PreludeOptions,
} from "./prelude.ts";

export type ProgramStart =
  | { readonly kind: "application" }
  | { readonly kind: "form" | "preview"; readonly id: string };

export interface ProgramPreparationOptions {
  readonly file?: string;
  readonly readLibrary: LibraryReader;
  readonly presentation?: Omit<PreludeOptions, "closeToTray"> & { readonly mobile?: boolean };
  /** An explicit form/preview does not use the application's document launch. */
  readonly start?: ProgramStart;
}

export type ProgramPreparationProblem =
  | {
      readonly kind: "project";
      readonly message: string;
      readonly unit?: string;
      readonly line?: number;
    }
  | {
      readonly kind: "library";
      readonly problems: readonly LibraryProblem[];
      readonly title?: string;
    };

type Construction = Pick<BootForm, "id" | "name" | "userConstructor">;

export interface PreparedProgram {
  readonly source: ProjectSource;
  readonly resolved: ResolvedLibraries;
  readonly forms: readonly Construction[];
  readonly userControls: readonly Construction[];
  readonly prelude: string;
  /** Construction only; hosts keep their observer and placement setup separate. */
  readonly boot: string;
  readonly answers: string;
  /** Separate from construction so a design preview never starts a kind. */
  readonly documents: string;
  readonly startup: {
    readonly form: string | null;
    readonly source: string;
    /** Open launch files after a separate launcher finishes. */
    readonly followup: string;
  };
}

export type ProgramPreparation =
  | { readonly ok: true; readonly program: PreparedProgram }
  | { readonly ok: false; readonly problem: ProgramPreparationProblem };

export async function prepareProgram(
  project: ProjectDoc,
  options: ProgramPreparationOptions,
): Promise<ProgramPreparation> {
  const refuse = (message: string, unit?: string, line?: number): ProgramPreparation => ({
    ok: false,
    problem: {
      kind: "project",
      message,
      ...(unit === undefined ? {} : { unit }),
      ...(line === undefined ? {} : { line }),
    },
  });
  const code = new Map<string, string>();
  const forms: Construction[] = [];
  const parts: Construction[] = [];
  const construction = (
    id: string,
    name: string,
    cls: NonNullable<ReturnType<typeof findClass>>,
  ) => ({
    id,
    name,
    userConstructor: cls.members.some(
      (m) => m.kind === "constructor" && m.name === "new" && m.params.length === 0,
    ),
  });
  for (const { id, doc } of project.forms) {
    const name = doc.form.name;
    const cls = findClass(outline(doc.code), name);
    if (!cls)
      return refuse(
        `Compile error: ${name}'s code has no class ${name}. It must declare \`class ${name} is Window\`.`,
        id,
      );
    const runnable = runnableFormCode(doc.code, name);
    if (runnable === null)
      return refuse(
        `Compile error: ${name}'s class must be declared \`class ${name} is Window\`.`,
        id,
        cls.startLine,
      );
    code.set(id, runnable);
    forms.push(construction(id, name, cls));
  }
  const circular = selfPlacingUserControl(project);
  if (circular)
    return refuse(
      `${circular.doc.form.name} is placed inside itself, so it could never be built. Remove it from its own surface.`,
      circular.id,
    );
  for (const { id, doc } of project.userControls) {
    const name = doc.form.name;
    const cls = findClass(outline(doc.code), name);
    const runnable = cls ? runnableUserControlCode(doc.code, name) : null;
    if (!cls || runnable === null)
      return refuse(
        `Compile error: ${name}'s class must be declared \`class ${name} is UserControl\`.`,
        id,
        cls?.startLine,
      );
    code.set(id, runnable);
    parts.push(construction(id, name, cls));
  }
  const start = options.start ?? { kind: "application" };
  const startup = start.kind === "application" ? project.project.startup : start.id;
  if (startup === STARTUP_MAIN) {
    if (!hasMainRun(project))
      return refuse(
        "Compile error: the startup object is Main.run(), but no module declares `class Main` with `static run()`.",
      );
  } else if (!project.forms.some((f) => f.id === startup)) {
    return refuse("The project has no startup form. Choose one in Project Properties.");
  }
  const resolved = await resolveLibraries(project, options.file ?? "", options.readLibrary);
  const bad = resolved.problems[0];
  if (bad) {
    const title = bad.from === null ? undefined : resolved.libraries.get(bad.from)?.title;
    return {
      ok: false,
      problem: { kind: "library", problems: resolved.problems, ...(title ? { title } : {}) },
    };
  }
  const runnable: ProjectDoc = {
    ...project,
    forms: project.forms.map((f) => ({
      id: f.id,
      doc: { ...f.doc, code: defined(code.get(f.id), "required code.get(f.id)") },
    })),
    userControls: project.userControls.map((u) => ({
      id: u.id,
      doc: { ...u.doc, code: defined(code.get(u.id), "required code.get(u.id)") },
    })),
  };
  const units = [...project.forms.map((f) => f.doc), ...project.modules];
  const verbs = verbMethods(units);
  const exports = new Map([...verbMethods(units, "Exports")].filter(([, m]) => m.takesArgs));
  const named = registryUserControls(project, libraryControlsOf(resolved)).map((u) => ({
    name: u.doc.form.name,
    id: u.id,
  }));
  const onDevice = <T extends { readonly doc: ProjectDoc["forms"][number]["doc"] }>(f: T): T =>
    options.presentation?.mobile ? { ...f, doc: withMobileOverrides(f.doc) } : f;
  const docSpec = project.project.app.document;
  const docForm = docSpec ? project.forms.find((f) => f.id === docSpec.form) : undefined;
  const documentStartup = start.kind === "application" && docForm?.id === startup;
  return {
    ok: true,
    program: {
      source: projectSource(runnable),
      resolved,
      forms,
      userControls: parts,
      prelude: preludeSource(
        preludeForms(project.forms.map(onDevice)),
        preludeForms(project.userControls.map(onDevice)),
        project.records,
        { ...options.presentation, closeToTray: project.project.app.closeToTray },
      ),
      boot: bootSource(forms, parts, named),
      answers: verbsSource(verbs.values(), exports.values()),
      documents:
        docSpec && docForm
          ? documentsSource(
              docSpec,
              docForm.id,
              project.project.app.scheme,
              viewedExts(project.project.app),
            )
          : "",
      startup: {
        followup:
          start.kind === "application" && docForm && !documentStartup
            ? documentsStartSource(false)
            : "",
        form: startup === STARTUP_MAIN ? null : startup,
        source: documentStartup
          ? documentsStartSource(true)
          : startSource(
              startup === STARTUP_MAIN ? "main" : { form: startup },
              start.kind === "preview",
            ),
      },
    },
  };
}
