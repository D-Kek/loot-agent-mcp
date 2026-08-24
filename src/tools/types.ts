import type { ZodRawShape } from "zod";

/**
 * One MCP tool: name, plain-voice description, zod input shape, and a handler
 * returning a JSON-able object (bigints allowed; the server entry stringifies
 * them). Handlers throw Error with an honest message on any refusal; the
 * server entry converts throws into isError tool results.
 */
export interface ToolDef {
  name: string;
  description: string;
  inputSchema: ZodRawShape;
  handler: (input: Record<string, unknown>) => Promise<unknown>;
}
