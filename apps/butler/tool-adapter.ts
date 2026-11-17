// Butler's tools use real Zod schemas and a one-argument executor. The AI
// SDK also admits other schema forms and optional executors; check this
// narrower adapter boundary before using those capabilities.
import { z } from "../../vendor/ai/ai.mjs";

function toolSchema(tool: unknown): z.ZodType {
  if (tool === null || typeof tool !== "object" || !("inputSchema" in tool)) {
    throw new TypeError("Butler tool has no input schema");
  }
  if (!(tool.inputSchema instanceof z.ZodType)) {
    throw new TypeError("Butler tools require a Zod input schema");
  }
  return tool.inputSchema;
}

export function butlerToolSpecs(tools: Readonly<Record<string, unknown>>, appIds: string[]) {
  return Object.entries(tools).map(([name, tool]) => {
    const schema = toolSchema(tool);
    const parameters = z.toJSONSchema(schema);
    delete parameters.$schema;
    const app = parameters.properties?.app;
    if (app && typeof app === "object" && app.type === "string" && appIds.length) {
      app.enum = appIds;
    }
    const description =
      tool !== null && typeof tool === "object" && "description" in tool
        ? tool.description
        : undefined;
    if (description !== undefined && description !== null && typeof description !== "string") {
      throw new TypeError(`Butler tool ${name} has a non-string description`);
    }
    return { name, description: description ?? "", parameters };
  });
}

export function executeButlerTool(tool: unknown, input: unknown): Promise<unknown> {
  const schema = toolSchema(tool);
  const args: unknown = schema.parse(input ?? {});
  // Resolve the member after parsing: a schema transform may update it.
  if (tool === null || typeof tool !== "object" || !("execute" in tool)) {
    throw new TypeError("Butler tool has no executor");
  }
  const execute = tool.execute;
  if (typeof execute !== "function") throw new TypeError("Butler tool has no executor");
  const result: unknown = Reflect.apply(execute, tool, [args]);
  // The caller awaits the executor. Promise.resolve performs that same
  // assimilation and retains an existing native Promise unchanged.
  return Promise.resolve(result);
}

/** The existing human-facing tool/error echo uses JavaScript String coercion. */
export function toolEchoText(value: unknown): string {
  return String(value);
}
